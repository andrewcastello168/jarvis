import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Injectable,
  Put,
  Req,
  Res,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import type { Response } from 'express';
import type { Knex } from 'knex';
import { z } from 'zod';
import { AccessGuard, AuthRateLimit } from '../auth.js';
import { CONFIG, DB, type Config } from '../config.js';
import { ApiError, type AuthenticatedRequest, validate } from '../http.js';
import { verifyPassword, hashPassword } from '../password.js';
import { audit, denied, seal } from './security.js';
import { credential, vendors } from './runtime.js';

export async function actor(db: Knex, id: string, lock = false) {
  const row = await db('jarvis_users')
    .where({ id, status: 'active' })
    .whereIn('role', ['owner', 'admin'])
    .modify((query) => {
      if (lock) query.forShare();
    })
    .first('id', 'role', 'email');
  if (!row) throw denied();
  return row;
}

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(@Inject(DB) private readonly db: Knex) {}
  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    await actor(this.db, req.identity.userId);
    return true;
  }
}

export async function change<T>(
  db: Knex,
  req: AuthenticatedRequest,
  action: string,
  target: string,
  work: (tx: Knex.Transaction, owner: boolean) => Promise<T>,
  detail: object = {},
) {
  const id = req.identity.userId;
  return db
    .transaction(async (tx) => {
      // Serialize permission changes with privileged writes, including role rechecks.
      await tx('jarvis_system').forUpdate().first('singleton');
      const admin = await actor(tx, id, true);
      const result = await work(tx, admin.role === 'owner');
      const outcome =
        result &&
        typeof result === 'object' &&
        (('ok' in result && result.ok === false) ||
          ('failed' in result && result.failed === true) ||
          ('missing' in result && Array.isArray(result.missing) && result.missing.length > 0))
          ? 'failed'
          : 'success';
      await audit(tx, id, action, target, { result: outcome, ...detail });
      return result ?? { saved: true };
    })
    .catch(async (error) => {
      // The privileged write rolled back. Retain a bounded refusal event only,
      // with no proposed settings, provider errors or credentials.
      if (error instanceof ApiError && [403, 409].includes(error.getStatus())) {
        await audit(db, id, action, target, { result: error.getStatus() === 403 ? 'denied' : 'conflict' });
      }
      throw error;
    });
}

@Controller('account')
@UseGuards(AccessGuard)
export class AccountController {
  constructor(
    @Inject(DB) private readonly db: Knex,
    @Inject(CONFIG) private readonly config: Config,
    private readonly limiter: AuthRateLimit,
  ) {}

  @Get('access')
  async access(@Req() { identity }: AuthenticatedRequest) {
    const user = await this.db('jarvis_users').where({ id: identity.userId }).first('role', 'ai_access');
    return { protected: user.role === 'owner', mode: user.ai_access };
  }

  @Put('credential')
  async update(@Req() { identity }: AuthenticatedRequest, @Body() body: unknown) {
    const input = validate(
      z.union([z.strictObject({ provider: vendors, key: credential }), z.strictObject({ remove: z.literal(true) })]),
      body,
    );
    const id = identity.userId;
    return this.db.transaction(async (tx) => {
      const user = await tx('jarvis_users').where({ id, status: 'active' }).forUpdate().first('ai_access');
      if (!user) throw denied();
      const provider = 'remove' in input ? null : input.provider;
      if (
        provider &&
        (!this.config.management.allowByok ||
          user.ai_access !== 'byok' ||
          !this.config.management.models.some((row) => row.provider === provider))
      )
        throw denied();
      await tx('jarvis_users')
        .where({ id })
        .update({
          personal_provider: provider,
          personal_key:
            'remove' in input ? null : seal(this.config.credentialKey, 'user/' + id + '/' + provider, input.key),
        });
      await audit(tx, id, provider ? 'credential.saved' : 'credential.removed', id);
      return { configured: !!provider };
    });
  }

  @Put('password')
  @HttpCode(204)
  async changePassword(
    @Req() { identity }: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
    @Body() body: unknown,
  ) {
    const id = identity.userId;
    this.limiter.check(res, 'password:' + id, 5);
    const { current, password } = validate(
      z
        .strictObject({ current: z.string().min(8).max(128), password: z.string().min(8).max(128) })
        .refine((v) => v.password !== v.current),
      body,
    );
    await this.db.transaction(async (tx) => {
      const user = await tx('jarvis_users').where({ id, status: 'active' }).forUpdate().first('password_hash');
      if (!user || !(await verifyPassword(current, user.password_hash)))
        throw new ApiError(403, 'CHECK_PASSWORD', 'Check your password.');
      await tx('jarvis_users')
        .where({ id })
        .update({ password_hash: await hashPassword(password) });
      await tx('jarvis_sessions').where({ user_id: id }).whereNull('revoked_at').update({ revoked_at: new Date() });
      await audit(tx, id, 'account.password_changed', id);
    });
  }

  @Delete()
  @HttpCode(204)
  async remove(
    @Req() { identity }: AuthenticatedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { password } = validate(
      z.strictObject({ password: z.string().min(8).max(128), confirm: z.literal('DELETE') }),
      body,
    );
    const id = identity.userId;
    this.limiter.check(res, 'account-delete:' + id, 5);
    await this.db.transaction(async (tx) => {
      const user = await tx('jarvis_users').where({ id, status: 'active' }).forUpdate().first('role', 'password_hash');
      if (!user || user.role === 'owner') throw denied();
      if (!(await verifyPassword(password, user.password_hash)))
        throw new ApiError(403, 'CHECK_PASSWORD', 'Check your password.');
      await audit(tx, id, 'account.deleted', id);
      await tx('jarvis_users').where({ id }).delete();
    });
  }
}
