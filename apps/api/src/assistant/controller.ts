import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Knex } from 'knex';
import { z } from 'zod';
import { AccessGuard } from '../auth.js';
import { DB } from '../config.js';
import { type AuthenticatedRequest, validate } from '../http.js';
import { calendarDate } from '../schemas.js';
import { ConversationService } from './conversations.js';
import { MemoryService } from './memories.js';
import { conflict, id, kinds, like, lockOwner, pageSize, search, title, unavailable, type ProjectRow } from './types.js';

const offset = z.coerce.number().int().min(0).max(5000).optional();
const chatsQuery = z.strictObject({ q: search.optional(), archived: z.enum(['true', 'false']).optional(), channel: z.enum(['text', 'voice']).optional(), offset });
const createChat = z.strictObject({ title: title.optional() });
const newChat = createChat.extend({ channel: z.enum(['text', 'voice']).optional() });
const chatPatch = createChat.extend({ archived: z.boolean().optional() });
const chatView = z.strictObject({ before: z.coerce.number().int().min(1).max(2000).optional() });
const memoryQuery = z.strictObject({ q: search.optional(), kind: z.enum(kinds).optional(), status: z.enum(['active', 'candidate', 'archived']).optional(), offset });
const memoryDraft = z.strictObject({ kind: z.enum(kinds), content: z.string().trim().min(1).max(500),
  key: title.optional(), expiresAt: z.iso.datetime().nullable().optional() });
const memoryPatch = memoryDraft.partial().extend({ action: z.enum(['confirm', 'archive', 'restore']).optional() });
const projectDraft = z.strictObject({
  title, summary: z.string().trim().max(1000).optional(), status: z.enum(['active', 'paused', 'completed', 'archived']).optional(),
  targetDate: z.iso.date().nullable().optional(),
});
const projectPatch = projectDraft.partial();

function publicProject(row: ProjectRow) {
  return {
    id: row.id, title: row.title, summary: row.summary, status: row.status,
    targetDate: calendarDate(row.target_date),
    updatedAt: row.updated_at,
  };
}

@Controller()
@UseGuards(AccessGuard)
export class AssistantController {
  constructor(private readonly chats: ConversationService, private readonly memory: MemoryService, @Inject(DB) private readonly db: Knex) {}

  @Get('conversations')
  conversations(@Req() { identity }: AuthenticatedRequest, @Query() query: unknown) {
    const input = validate(chatsQuery, query);
    return this.chats.list(identity.userId, { ...input, archived: input.archived === 'true' });
  }

  @Post('conversations')
  newConversation(@Req() { identity }: AuthenticatedRequest, @Body() body: unknown) {
    const input = validate(newChat, body);
    return this.chats.create(identity.userId, input.title, input.channel);
  }

  @Get('conversations/:id')
  conversation(@Req() { identity }: AuthenticatedRequest, @Param('id') key: string, @Query() query: unknown) {
    return this.chats.read(identity.userId, validate(id, key), validate(chatView, query).before);
  }

  @Patch('conversations/:id')
  editConversation(@Req() { identity }: AuthenticatedRequest, @Param('id') key: string, @Body() body: unknown) {
    return this.chats.patch(identity.userId, validate(id, key), validate(chatPatch, body));
  }

  @Delete('conversations/expired')
  async removeExpired(@Req() { identity }: AuthenticatedRequest) {
    return { removed: await this.chats.remove(identity.userId) };
  }

  @Delete('conversations/:id')
  @HttpCode(204)
  async deleteConversation(@Req() { identity }: AuthenticatedRequest, @Param('id') key: string) {
    await this.chats.remove(identity.userId, validate(id, key));
  }

  @Get('memories')
  memories(@Req() { identity }: AuthenticatedRequest, @Query() query: unknown) {
    return this.memory.list(identity.userId, validate(memoryQuery, query));
  }

  @Post('memories')
  newMemory(@Req() { identity }: AuthenticatedRequest, @Body() body: unknown) {
    return this.memory.add(identity.userId, validate(memoryDraft, body));
  }

  @Get('memories/:id')
  readMemory(@Req() { identity }: AuthenticatedRequest, @Param('id') key: string) {
    return this.memory.read(identity.userId, validate(id, key));
  }

  @Patch('memories/:id')
  reviseMemory(@Req() { identity }: AuthenticatedRequest, @Param('id') key: string, @Body() body: unknown) {
    return this.memory.patch(identity.userId, validate(id, key), validate(memoryPatch, body));
  }

  @Delete('memories')
  @HttpCode(204)
  clearMemory(@Req() {identity}:AuthenticatedRequest,@Body() body:unknown) {
    validate(z.strictObject({confirm:z.literal('CLEAR')}),body);
    return this.memory.clear(identity.userId);
  }

  @Delete('memories/:id')
  @HttpCode(204)
  deleteMemory(@Req() { identity }: AuthenticatedRequest, @Param('id') key: string) {
    return this.memory.remove(identity.userId, validate(id, key));
  }

  @Get('projects')
  async projects(@Req() { identity }: AuthenticatedRequest, @Query() query: unknown) {
    const input = validate(z.strictObject({ offset, q: search.optional() }), query);
    const rows = this.db<ProjectRow>('jarvis_projects').where({ user_id: identity.userId });
    if (input.q) rows.whereILike('title', like(input.q));
    const results = await rows.orderBy('updated_at', 'desc').orderBy('id').offset(input.offset ?? 0).limit(pageSize + 1);
    return { items: results.slice(0, pageSize).map(publicProject), hasMore: results.length > pageSize };
  }

  @Post('projects')
  newProject(@Req() { identity }: AuthenticatedRequest, @Body() body: unknown) {
    const input = validate(projectDraft, body);
    return this.db.transaction(async tx => {
      await lockOwner(tx, identity.userId);
      const count = await tx('jarvis_projects').where({ user_id: identity.userId }).count('* as count').first();
      if (Number(count?.count) >= 200) throw conflict('Delete a project before adding another.');
      const [row] = await tx<ProjectRow>('jarvis_projects').insert({
        user_id: identity.userId, title: input.title, summary: input.summary ?? '', status: input.status ?? 'active', target_date: input.targetDate,
      }).returning('*');
      return publicProject(row);
    });
  }

  @Patch('projects/:id')
  async editProject(@Req() { identity }: AuthenticatedRequest, @Param('id') key: string, @Body() body: unknown) {
    const input = validate(projectPatch, body);
    const [row] = await this.db<ProjectRow>('jarvis_projects').where({ user_id: identity.userId, id: validate(id, key) }).update({
      title: input.title, summary: input.summary, status: input.status, target_date: input.targetDate, updated_at: new Date(),
    }).returning('*');
    if (!row) throw unavailable();
    return publicProject(row);
  }

  @Delete('projects/:id')
  @HttpCode(204)
  async deleteProject(@Req() { identity }: AuthenticatedRequest, @Param('id') key: string) {
    if (!await this.db('jarvis_projects').where({ user_id: identity.userId, id: validate(id, key) }).delete()) throw unavailable();
  }
}
