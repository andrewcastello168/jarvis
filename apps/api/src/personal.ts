import { exactTopic, requireFollowSlot } from './topics/catalog.js';
import { TopicCollection } from './topics/collection.js';
import type { Response } from 'express';
import { Body, Controller, Delete, Get, HttpCode, Inject, Injectable, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { Knex } from 'knex';
import { suggestBackgrounds } from './personalization/backgrounds.js';
import { briefingTime } from './proactive/types.js';
import { z } from 'zod';
import { AccessGuard } from './auth.js';
import { CONFIG, DB, type Config } from './config.js';
import { ApiError, withinRequest, type AuthenticatedRequest, validate } from './http.js';
import { calendarDate, goalCreate, goalPatch, interestCreate, interestPatch, normalizeTopic, onboarding, preferencesPatch, profilePatch, timezone, uuid } from './schemas.js';

type ProfilePatch = z.output<typeof profilePatch>;
type InterestPatch = z.output<typeof interestPatch>;
type GoalPatch = z.output<typeof goalPatch>;
import { notificationDefaults } from './proactive/config.js';

type PreferencesPatch = z.output<typeof preferencesPatch>;

interface ProfileRow {
  user_id: string;
  display_name: string;
  occupation: string | null;
  other_interests: string[]; background_name: string | null;
  occupation_status: ProfilePatch['occupationStatus'];
  industry: string | null;
  description: string | null;
  language: ProfilePatch['language'];
  timezone: string;
  timezone_auto: boolean;
  onboarded_at: Date | null;
  updated_at: Date;
}

interface InterestRow {
  id: string;
  user_id: string;
  topic: string;
  normalized_topic: string;
  priority: number;
  active: boolean;
  origin: string;
}

interface GoalRow {
  id: string;
  user_id: string;
  title: string;
  description: string | null;
  priority: number;
  status: 'active' | 'paused' | 'completed';
  target_date: Date | string | null;
}

interface PreferencesRow {
  user_id: string;
  theme: 'dark' | 'light' | 'system';
  notifications: NonNullable<PreferencesPatch['notifications']>;
  discovery: NonNullable<PreferencesPatch['discovery']>;
  privacy: NonNullable<PreferencesPatch['privacy']>;
  voice: NonNullable<PreferencesPatch['voice']>;
  updated_at: Date;
}

function publicProfile(row: ProfileRow) {
  return {
    otherInterests: row.other_interests, backgroundName: row.background_name, displayName: row.display_name, occupationStatus: row.occupation_status, occupation: row.occupation, industry: row.industry, description: row.description,
    language: row.language, timezone: row.timezone, timezoneAuto: row.timezone_auto, onboardedAt: row.onboarded_at,
  };
}

function publicInterest(row: InterestRow) {
  return { id: row.id, topic: row.topic, priority: row.priority, active: row.active, origin: row.origin };
}

function publicGoal(row: GoalRow) {
  return {
    id: row.id, title: row.title, description: row.description, priority: row.priority,
    status: row.status, targetDate: calendarDate(row.target_date),
  };
}

async function publicPreferences(db: Knex, row: PreferencesRow) {
  return {
    theme: row.theme, briefingConfigured: Object.hasOwn(row.notifications, 'briefing'), notifications: { ...notificationDefaults, ...row.notifications, briefingTime: await briefingTime(db, row.notifications) },
    discovery: { explore: true, ...row.discovery }, privacy: { personalization: true, interestAiConsent: false, radarAiConsent: false, sourceDiscoveryConsent: false, pluginRoutingAi: false, personalMemory:true, automaticMemory: false, memoryAutoConfirm: false, conversationRetentionDays: 90, ...row.privacy },
    voice: { enabled: true, transcript: false, haptics: true, language: 'account', rate: 1, voiceId: null,
      autoPlayback: true, autoSubmit: false, continuous: false, ...row.voice },
  };
}

function missing() {
  return new ApiError(404, 'NOT_FOUND', 'This item does not exist.');
}

function fields<T extends object>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}

function interestConflict(error: unknown): never {
  if (typeof error === 'object' && error !== null && 'code' in error && error.code === '23505') {
    throw new ApiError(409, 'INTEREST_EXISTS', 'You already have this interest.');
  }
  throw error;
}

@Injectable()
export class PersonalService {
  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config) {}

  private zones?: string[];

  async timezones() {
    if (this.zones) return this.zones;
    // PostgreSQL includes IANA links such as Asia/Kolkata even on ICU releases
    // where supportedValuesOf only lists the older spelling.
    const primary = new Set(Intl.supportedValuesOf('timeZone'));
    const names = await this.db('pg_catalog.pg_timezone_names').whereLike('name', '%/%').pluck<string[]>('name');
    for (const name of names) {
      if (!primary.has(name) && timezone.safeParse(name).success) primary.add(name);
    }
    this.zones = ['UTC', ...[...primary].sort()];
    return this.zones;
  }

  backgrounds(query: string) {
    return suggestBackgrounds(this.db, query);
  }

  async profile(userId: string) {
    const row = await this.db<ProfileRow>('jarvis_profiles').where({ user_id: userId }).first();
    if (!row) throw missing();
    return publicProfile(row);
  }

  async patchProfile(userId: string, input: ProfilePatch) {
    if (input.deviceSync && input.timezone) {
      // Ignore a stale device update if another session chose a fixed zone.
      const [row] = await this.db<ProfileRow>('jarvis_profiles').where({ user_id: userId, timezone_auto: true })
        .update({ timezone: input.timezone, updated_at: new Date() }).returning('*');
      return row ? publicProfile(row) : this.profile(userId);
    }
    const [row] = await this.db<ProfileRow>('jarvis_profiles').where({ user_id: userId }).update(fields({
      other_interests: input.otherInterests, display_name: input.displayName, occupation: input.occupation, occupation_status: input.occupationStatus, industry: input.industry, description: input.description,
      language: input.language, timezone: input.timezone, timezone_auto: input.timezoneAuto, updated_at: new Date(),
    })).returning('*');
    if (!row) throw missing();
    return publicProfile(row);
  }

  async onboard(userId: string, input: z.output<typeof onboarding>) {
    return this.db.transaction(async trx => {
      await trx('jarvis_users').where({ id: userId }).forUpdate().first('id');
      const row = await trx<ProfileRow>('jarvis_profiles').where({ user_id: userId }).forUpdate().first();
      if (!row) throw missing();
      if (row.onboarded_at) return { profile: publicProfile(row), completed: false };

      if (input.interests.length) {
        await trx('jarvis_interests').insert(input.interests.map(topic => ({
          user_id: userId, topic, normalized_topic: normalizeTopic(topic), origin: 'onboarding',
        }))).onConflict(['user_id', 'normalized_topic']).ignore();
      }
      if (input.goals.length) {
        const titles = [...new Set(input.goals)];
        await trx('jarvis_goals').insert(titles.map(title => ({ user_id: userId, title })));
      }
      if (input.watchlist.length) {
        const current = await trx('jarvis_watchlists').where({ user_id: userId }).count('* as total').first();
        for (const topic of input.watchlist.slice(0, Math.max(0, 40 - Number(current?.total)))) {
          const topicId = await exactTopic(trx, topic);
          if (topicId) await requireFollowSlot(trx, userId, this.config.interests.followLimit);
          await trx('jarvis_watchlists').insert({
            user_id: userId, topic, normalized_topic: normalizeTopic(topic), topic_id: topicId,
          }).onConflict().ignore();
        }
      }
      const now = new Date();
      const [completed] = await trx<ProfileRow>('jarvis_profiles').where({ user_id: userId }).update({
        display_name: input.displayName, occupation: input.occupation, language: input.language, timezone: input.timezone,
        onboarded_at: now, updated_at: now,
      }).returning('*');
      return { profile: publicProfile(completed), completed: true };
    });
  }

  async interests(userId: string) {
    const rows = await this.db<InterestRow>('jarvis_interests').where({ user_id: userId }).orderBy('created_at').orderBy('id');
    return rows.map(publicInterest);
  }

  async createInterest(userId: string, input: z.output<typeof interestCreate>) {
    try {
      const [row] = await this.db<InterestRow>('jarvis_interests').insert(fields({
        user_id: userId, topic: input.topic, normalized_topic: normalizeTopic(input.topic), priority: input.priority,
      })).returning('*');
      return publicInterest(row);
    } catch (error) { return interestConflict(error); }
  }

  async patchInterest(userId: string, id: string, input: InterestPatch) {
    try {
      const [row] = await this.db<InterestRow>('jarvis_interests').where({ id, user_id: userId }).update(fields({
        topic: input.topic, normalized_topic: input.topic === undefined ? undefined : normalizeTopic(input.topic),
        priority: input.priority, active: input.active, updated_at: new Date(),
      })).returning('*');
      if (!row) throw missing();
      return publicInterest(row);
    } catch (error) { return interestConflict(error); }
  }

  async goals(userId: string) {
    const rows = await this.db<GoalRow>('jarvis_goals').where({ user_id: userId }).orderBy('created_at').orderBy('id');
    return rows.map(publicGoal);
  }

  async createGoal(userId: string, input: z.output<typeof goalCreate>) {
    const [row] = await this.db<GoalRow>('jarvis_goals').insert(fields({
      user_id: userId, title: input.title, description: input.description, priority: input.priority,
      status: input.status, target_date: input.targetDate,
    })).returning('*');
    return publicGoal(row);
  }

  async patchGoal(userId: string, id: string, input: GoalPatch) {
    const [row] = await this.db<GoalRow>('jarvis_goals').where({ id, user_id: userId }).update(fields({
      title: input.title, description: input.description, priority: input.priority,
      status: input.status, target_date: input.targetDate, updated_at: new Date(),
    })).returning('*');
    if (!row) throw missing();
    return publicGoal(row);
  }

  async remove(userId: string, table: 'jarvis_goals' | 'jarvis_interests', id: string) {
    const deleted = await this.db(table).where({ id, user_id: userId }).delete();
    if (!deleted) throw missing();
  }

  async preferences(userId: string) {
    const row = await this.db<PreferencesRow>('jarvis_preferences').where({ user_id: userId }).first();
    if (!row) throw missing();
    return publicPreferences(this.db, row);
  }

  async patchPreferences(userId: string, input: PreferencesPatch) {
    return this.db.transaction(async trx => {
      if (input.deliveryZone) {
        const updated = await trx('jarvis_profiles').where({user_id:userId}).update({
          timezone:input.deliveryZone, timezone_auto:false, updated_at:new Date(),
        });
        if (!updated) throw missing();
      }
      const row = await trx<PreferencesRow>('jarvis_preferences').where({ user_id: userId }).forUpdate().first();
      if (!row) throw missing();
      const [updated] = await trx<PreferencesRow>('jarvis_preferences').where({ user_id: userId }).update({
        theme: input.theme ?? row.theme,
        notifications: { ...row.notifications, ...input.notifications },
        discovery: { ...row.discovery, ...input.discovery },
        privacy: { ...row.privacy, ...input.privacy },
        voice: { ...row.voice, ...input.voice },
        updated_at: new Date(),
      }).returning('*');
      return publicPreferences(trx, updated);
    });
  }
}

@Controller()
@UseGuards(AccessGuard)
export class PersonalController {
  constructor(private readonly personal: PersonalService, private readonly collection: TopicCollection) {}

  @Get('profile/backgrounds')
  backgrounds(@Query('q') query: unknown) {
    return this.personal.backgrounds(validate(z.string().trim().max(120), query));
  }

  @Get('profile/timezones')
  timezones() {
    return this.personal.timezones();
  }

  @Get('profile')
  profile(@Req() request: AuthenticatedRequest) {
    return this.personal.profile(request.identity.userId);
  }

  @Patch('profile')
  patchProfile(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    return this.personal.patchProfile(request.identity.userId, validate(profilePatch, body));
  }

  @Post('profile/onboarding')
  @HttpCode(200)
  async onboard(@Req() request: AuthenticatedRequest, @Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const input = validate(onboarding, body);
    const owner = request.identity.userId;
    const { profile, completed } = await this.personal.onboard(owner, input);
    if (completed && input.watchlist.length) {
      await withinRequest(response, 2500, signal => this.collection.warm(owner, signal)).catch(() => {
        // The saved subscriptions and Radar revision are available for scheduled processing.
      });
    }
    return profile;
  }

  @Get('interests')
  interests(@Req() request: AuthenticatedRequest) {
    return this.personal.interests(request.identity.userId);
  }

  @Post('interests')
  createInterest(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    return this.personal.createInterest(request.identity.userId, validate(interestCreate, body));
  }

  @Patch('interests/:id')
  patchInterest(@Req() request: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.personal.patchInterest(request.identity.userId, validate(uuid, id), validate(interestPatch, body));
  }

  @Delete('interests/:id')
  @HttpCode(204)
  async deleteInterest(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    await this.personal.remove(request.identity.userId, 'jarvis_interests', validate(uuid, id));
  }

  @Get('goals')
  goals(@Req() request: AuthenticatedRequest) {
    return this.personal.goals(request.identity.userId);
  }

  @Post('goals')
  createGoal(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    return this.personal.createGoal(request.identity.userId, validate(goalCreate, body));
  }

  @Patch('goals/:id')
  patchGoal(@Req() request: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.personal.patchGoal(request.identity.userId, validate(uuid, id), validate(goalPatch, body));
  }

  @Delete('goals/:id')
  @HttpCode(204)
  async deleteGoal(@Req() request: AuthenticatedRequest, @Param('id') id: string) {
    await this.personal.remove(request.identity.userId, 'jarvis_goals', validate(uuid, id));
  }

  @Get('preferences')
  preferences(@Req() request: AuthenticatedRequest) {
    return this.personal.preferences(request.identity.userId);
  }

  @Patch('preferences')
  patchPreferences(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    return this.personal.patchPreferences(request.identity.userId, validate(preferencesPatch, body));
  }
}
