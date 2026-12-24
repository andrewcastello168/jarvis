import { Body, Delete, Param, CanActivate, Controller, ExecutionContext, Get, HttpCode, Inject, Injectable, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import { SignJWT, jwtVerify } from 'jose';
import { z } from 'zod';
import { CONFIG, DB, type Config } from './config.js';
import { ApiError, type AuthenticatedRequest, validate } from './http.js';
import { hashPassword, verifyPassword } from './password.js';
import { credentials, refreshBody, registration, uuid } from './schemas.js';

interface User {
  id: string;
  email: string;
  password_hash: string;
  status: 'active' | 'disabled';
  created_at: Date;
}

interface Session {
  id: string;
  user_id: string;
  family_id: string;
  refresh_token_hash: string;
  device_label: string | null;
  expires_at: Date;
  rotated_at: Date | null;
  revoked_at: Date | null;
}

const issuer = 'jarvis-api';
const audience = 'jarvis-client';
const cookieName = 'jarvis_refresh';
const tokenPattern = /^([a-f0-9-]{36})\.[A-Za-z0-9_-]{43}$/;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const invalidSession = () => new ApiError(401, 'INVALID_SESSION', 'Sign in to continue.');
const invalidCredentials = () => new ApiError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');

function duplicate(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505';
}

@Injectable()
export class AuthService {
  private readonly decoy = hashPassword(randomBytes(32).toString('base64url'));

  constructor(@Inject(DB) private readonly db: Knex, @Inject(CONFIG) private readonly config: Config) {}

  async register(input: z.output<typeof registration>) {
    const password = await hashPassword(input.password);
    try {
      const issued = await this.db.transaction(async trx => {
        if (this.config.management.available && (await trx('jarvis_system').forShare().first('settings')).settings.registration === false) {
          throw new ApiError(403, 'REGISTRATION_DISABLED', 'New registrations are closed.');
        }
        const [user] = await trx<User>('jarvis_users').insert({ email: input.email, password_hash: password }).returning('*');
        await trx('jarvis_profiles').insert({ user_id: user.id, display_name: input.displayName });
        await trx('jarvis_preferences').insert({ user_id: user.id });
        return this.newFamily(trx, user.id, input.deviceLabel);
      });
      return this.tokens(issued);
    } catch (error) {
      if (duplicate(error)) throw new ApiError(409, 'EMAIL_IN_USE', 'An account already uses this email.');
      throw error;
    }
  }

  async login(input: z.output<typeof credentials>) {
    const user = await this.db<User>('jarvis_users').where({ email: input.email }).first();
    const verified = await verifyPassword(input.password, user?.password_hash ?? await this.decoy);
    if (!verified || user?.status !== 'active') throw invalidCredentials();
    const issued = await this.db.transaction(async trx => {
      const current = await this.lockUser(trx, user.id);
      if (current?.status !== 'active' || current.password_hash !== user.password_hash) throw invalidCredentials();
      return this.newFamily(trx, user.id, input.deviceLabel);
    });
    return this.tokens(issued);
  }

  private lockUser(trx: Knex.Transaction, userId: string) {
    // All session mutations serialize on the owning user before touching session rows.
    return trx<User>('jarvis_users').where({ id: userId }).forUpdate().first();
  }

  private newFamily(trx: Knex.Transaction, userId: string, label?: string) {
    return this.createSession(trx, userId, randomUUID(), new Date(Date.now() + this.config.refreshTtl * 1000), label ?? null);
  }

  private async createSession(trx: Knex.Transaction, userId: string, familyId: string, expiresAt: Date, label: string | null) {
    const id = randomUUID();
    const refreshToken = `${id}.${randomBytes(32).toString('base64url')}`;
    await trx<Session>('jarvis_sessions').insert({
      id, user_id: userId, family_id: familyId, refresh_token_hash: digest(refreshToken),
      expires_at: expiresAt, device_label: label,
    });
    return { userId, familyId, refreshToken, expiresAt };
  }

  private async tokens(issued: Awaited<ReturnType<AuthService['createSession']>>) {
    const expiresAt = Math.min(Math.floor(Date.now() / 1000) + this.config.accessTtl, Math.floor(issued.expiresAt.getTime() / 1000));
    const accessToken = await new SignJWT({ sid: issued.familyId }).setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(issued.userId).setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime(expiresAt)
      .sign(this.config.jwtSecret);
    return { userId: issued.userId, accessToken, refreshToken: issued.refreshToken, refreshExpiresAt: issued.expiresAt };
  }

  private findToken(db: Knex, token: string) {
    const id = tokenPattern.exec(token)?.[1];
    if (!id || !uuid.safeParse(id).success) return;
    return db<Session>('jarvis_sessions').where({ id, refresh_token_hash: digest(token) }).first();
  }

  async refresh(token: string) {
    const candidate = await this.findToken(this.db, token);
    if (!candidate) throw invalidSession();
    const issued = await this.db.transaction(async trx => {
      const user = await this.lockUser(trx, candidate.user_id);
      const row = await this.findToken(trx, token);
      const now = new Date();
      if (user?.status !== 'active' || !row || row.expires_at <= now || row.revoked_at) return null;
      if (row.rotated_at) {
        await this.revoke(trx, row.user_id, row.family_id);
        return null;
      }
      await trx('jarvis_sessions').where({ id: row.id }).update({ rotated_at: now, updated_at: now });
      return this.createSession(trx, row.user_id, row.family_id, row.expires_at, row.device_label);
    });
    // Commit a reuse-triggered family revocation before returning 401.
    if (!issued) throw invalidSession();
    return this.tokens(issued);
  }

  async logout(token: string) {
    const candidate = await this.findToken(this.db, token);
    if (!candidate) return;
    await this.db.transaction(async trx => {
      await this.lockUser(trx, candidate.user_id);
      await this.revoke(trx, candidate.user_id, candidate.family_id);
    });
  }

  async sessions(userId:string, familyId:string) {
    const sessions = await this.db('jarvis_sessions').where({user_id:userId}).whereNull('rotated_at').whereNull('revoked_at')
      .where('expires_at','>',new Date()).orderBy('created_at','desc').select('device_label','family_id','expires_at');
    return sessions.map(item=>({id:item.family_id,label:item.device_label,current:item.family_id===familyId,expiresAt:item.expires_at}));
  }

  async endSession(userId:string,current:string,id:string) {
    if (id===current) throw new ApiError(409,'CURRENT_SESSION','Use Sign out on this device.');
    await this.db.transaction(async tx=>{
      await this.lockUser(tx,userId);
      await this.revoke(tx,userId,id);
    });
  }

  async logoutAll(userId: string) {
    await this.db.transaction(async trx => {
      await this.lockUser(trx, userId);
      await this.revoke(trx, userId);
    });
  }

  private revoke(trx: Knex.Transaction, userId: string, familyId?: string) {
    const now = new Date();
    const sessions = trx('jarvis_sessions').where({ user_id: userId }).whereNull('revoked_at');
    if (familyId) sessions.where({ family_id: familyId });
    return sessions.update({ revoked_at: now, updated_at: now });
  }

  async identify(token: string) {
    const identity = await jwtVerify(token, this.config.jwtSecret, {
      algorithms: ['HS256'], issuer, audience, typ: 'JWT', requiredClaims: ['sub', 'iat', 'exp'],
    }).then(({ payload }) => z.object({ sub: uuid, sid: uuid }).safeParse(payload)).catch(() => null);
    if (!identity?.success) throw invalidSession();
    const { sub, sid } = identity.data;
    const active = await this.db('jarvis_sessions as session').join('jarvis_users as owner', 'owner.id', 'session.user_id')
      .where({ 'session.user_id': sub, 'session.family_id': sid, 'owner.status': 'active' })
      .whereNull('session.revoked_at').whereNull('session.rotated_at').where('session.expires_at', '>', new Date())
      .first('session.id');
    if (!active) throw invalidSession();
    return { userId: sub, familyId: sid };
  }

  async currentUser(id: string) {
    const user = await this.db<User>('jarvis_users').where({ id, status: 'active' }).first('id', 'email', 'created_at');
    if (!user) throw invalidSession();
    return { id: user.id, email: user.email, createdAt: user.created_at };
  }
}

@Injectable()
export class AccessGuard implements CanActivate {
  constructor(private readonly auth: AuthService) {}

  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = /^Bearer ([A-Za-z0-9._-]{1,2048})$/i.exec(request.headers.authorization ?? '')?.[1];
    if (!token) throw invalidSession();
    request.identity = await this.auth.identify(token);
    return true;
  }
}

@Injectable()
export class AuthRateLimit {
  private readonly buckets = new Map<string, { attempts: number; expires: number }>();
  private sweepAt = 0;

  check(response: Response, key: string, maximum: number) {
    const now = Date.now();
    if (now >= this.sweepAt) {
      for (const [name, bucket] of this.buckets) if (bucket.expires <= now) this.buckets.delete(name);
      this.sweepAt = now + 15000;
    }
    const bucket = this.buckets.get(key);
    if (bucket && bucket.expires > now) {
      if (bucket.attempts < maximum) { bucket.attempts++; return; }
      response.setHeader('Retry-After', Math.ceil((bucket.expires - now) / 1000));
    } else if (this.buckets.size < 10000) {
      this.buckets.set(key, { attempts: 1, expires: now + 60000 });
      return;
    } else {
      response.setHeader('Retry-After', 60);
    }
    throw new ApiError(429, 'RATE_LIMITED', 'Too many attempts. Try again shortly.');
  }
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly rate: AuthRateLimit,
    @Inject(CONFIG) private readonly config: Config) {}

  private browserOrigin(request: Request) {
    const origin = request.headers.origin;
    if (origin === undefined) return null;
    if (!this.config.webOrigins.includes(origin)) throw new ApiError(403, 'ORIGIN_DENIED', 'This browser origin is not allowed.');
    return origin;
  }

  private cookieOptions(origin: string) {
    return { httpOnly: true, sameSite: 'strict' as const, secure: origin.startsWith('https:'), path: '/auth' };
  }

  private send(response: Response, origin: string | null, tokens: Awaited<ReturnType<AuthService['login']>>) {
    if (!origin) return { userId: tokens.userId, accessToken: tokens.accessToken, refreshToken: tokens.refreshToken };
    response.cookie(cookieName, tokens.refreshToken, {
      ...this.cookieOptions(origin), maxAge: Math.max(0, tokens.refreshExpiresAt.getTime() - Date.now()),
    });
    return { userId: tokens.userId, accessToken: tokens.accessToken };
  }

  private refreshCredential(request: Request, origin: string | null, body: unknown) {
    const input = validate(refreshBody, body ?? {});
    if (!origin) return input.refreshToken;
    if (input.refreshToken) throw new ApiError(400, 'COOKIE_REQUIRED', 'Browser sessions use the session cookie.');
    return request.headers.cookie?.split(';').map(pair => pair.trim())
      .find(pair => pair.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  }

  @Post('register')
  async register(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: unknown) {
    const origin = this.browserOrigin(request);
    this.rate.check(response, `register:${request.ip}`, 12);
    return this.send(response, origin, await this.auth.register(validate(registration, body)));
  }

  @Post('login')
  @HttpCode(200)
  async login(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: unknown) {
    const origin = this.browserOrigin(request);
    this.rate.check(response, `login:${request.ip}`, 30);
    const input = validate(credentials, body);
    this.rate.check(response, `login:${request.ip}:${digest(input.email)}`, 5);
    return this.send(response, origin, await this.auth.login(input));
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: unknown) {
    const origin = this.browserOrigin(request);
    const token = this.refreshCredential(request, origin, body);
    if (!token) throw invalidSession();
    try {
      return this.send(response, origin, await this.auth.refresh(token));
    } catch (error) {
      if (origin && error instanceof ApiError && error.getStatus() === 401) response.clearCookie(cookieName, this.cookieOptions(origin));
      throw error;
    }
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: unknown) {
    const origin = this.browserOrigin(request);
    const token = this.refreshCredential(request, origin, body);
    if (token) await this.auth.logout(token);
    if (origin) response.clearCookie(cookieName, this.cookieOptions(origin));
  }

  @Get('sessions')
  @UseGuards(AccessGuard)
  sessions(@Req() {identity}:AuthenticatedRequest) {
    return this.auth.sessions(identity.userId,identity.familyId);
  }

  @Delete('sessions/:family')
  @UseGuards(AccessGuard)
  @HttpCode(204)
  endSession(@Req() {identity}:AuthenticatedRequest,@Param('family') family:string) {
    return this.auth.endSession(identity.userId,identity.familyId,validate(uuid,family));
  }

  @Post('logout-all')
  @HttpCode(204)
  @UseGuards(AccessGuard)
  async logoutAll(@Req() request: AuthenticatedRequest, @Res({ passthrough: true }) response: Response) {
    const origin = this.browserOrigin(request);
    await this.auth.logoutAll(request.identity.userId);
    if (origin) response.clearCookie(cookieName, this.cookieOptions(origin));
  }

  @Get('me')
  @UseGuards(AccessGuard)
  me(@Req() request: AuthenticatedRequest) {
    return this.auth.currentUser(request.identity.userId);
  }
}
