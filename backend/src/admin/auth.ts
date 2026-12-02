import { CanActivate, Controller, ExecutionContext, Get, Injectable, Post, Req, Body, UnauthorizedException, UseGuards, HttpException, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { argon2id, hash, verify } from 'argon2';
import type { Pool } from 'pg';
import type { Request } from 'express';
import { AdminDatabase } from './database.js';
import { object, text, invalid } from './validation.js';
export const passwordOptions={type:argon2id,memoryCost:65536,timeCost:3,parallelism:1} as const;
export function password(value: unknown): string {
  if (typeof value!=='string' || value.length<12 || Buffer.byteLength(value,'utf8')>1024) return invalid();
  return value;
}
export function loginIdentifier(value: unknown) {
  const login=text(value).toLowerCase();
  if (!/^[a-z0-9][a-z0-9@._+-]{2,199}$/.test(login)) return invalid();
  return login;
}
export async function bootstrapAdmin(pool: Pool, login: unknown, raw: unknown) {
  const normalized=loginIdentifier(login), digest=await hash(password(raw),passwordOptions);
  const c=await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(725190024)');
    if ((await c.query('SELECT id FROM public.admin_users LIMIT 1')).rowCount) throw new Error('Admin already bootstrapped');
    const id=randomUUID();
    await c.query("INSERT INTO public.admin_users(id,login,password_hash,display_name,role) VALUES($1,$2,$3,$2,'ADMIN')",[id,normalized,digest]);
    await c.query('COMMIT'); return {id,login:normalized};
  } catch(error) { await c.query('ROLLBACK'); throw error; } finally { c.release(); }
}
export type AdminRequest=Request & {admin:{id:string;sessionId:string;login:string;display_name:string;role:string}};
const tokenHash=(raw:string)=>createHash('sha256').update(raw).digest('hex');
@Injectable()
export class AdminAuthService {
  private readonly attempts=new Map<string,{count:number;until:number}>();
  private readonly dummy=hash(randomBytes(32),passwordOptions);
  private verifying=0;
  constructor(private readonly db: AdminDatabase, private readonly config: ConfigService) {}
  private throttle(ip:string, login:string) {
    const now=Date.now();
    for (const [key,value] of this.attempts) if (value.until<=now) this.attempts.delete(key);
    const keys=[`ip:${tokenHash(ip)}`,`login:${tokenHash(login)}`];
    const limit=this.config.getOrThrow<number>('ADMIN_LOGIN_LIMIT');
    if (this.attempts.size+keys.filter(k=>!this.attempts.has(k)).length>10000 || keys.some((k,i)=>(this.attempts.get(k)?.count ?? 0)>=(i===0?limit*3:limit))) throw new HttpException('Rate limit exceeded',429);
    for (const key of keys) { const entry=this.attempts.get(key) ?? {count:0,until:now+900000}; entry.count++; this.attempts.set(key,entry); }
  }
  async login(body:unknown,ip:string) {
    const b=object(body,['login','password']);
    const login=loginIdentifier(b.login),raw=password(b.password);
    this.throttle(ip,login);
    if (this.verifying>=4) throw new HttpException('Rate limit exceeded',429);
    this.verifying++;
    try {
      const user=(await this.db.pool.query('SELECT id,password_hash,session_version FROM public.admin_users WHERE login=$1',[login])).rows[0];
      const valid=await verify(user?.password_hash ?? await this.dummy,raw);
      if (!valid || !user) throw new UnauthorizedException('Invalid authentication');
      const rawToken=`adm_${randomBytes(32).toString('base64url')}`,id=randomUUID();
      const expires=new Date(Date.now()+this.config.getOrThrow<number>('ADMIN_SESSION_TTL_SECONDS')*1000);
      // One short owner-executed statement synchronizes issuance with disable.
      const issued=await this.db.pool.query('SELECT public.issue_admin_session($1,$2,$3,$4,$5,$6) AS issued',
        [id,user.id,tokenHash(rawToken),expires,user.password_hash,user.session_version]);
      if (!issued.rows[0]?.issued) throw new UnauthorizedException('Invalid authentication');
      return {token:rawToken,tokenType:'Bearer',expiresAt:expires.toISOString()};
    } finally { this.verifying--; }
  }
  async authenticate(raw:string) {
    if (!/^adm_[A-Za-z0-9_-]{43}$/.test(raw)) return null;
    const row=(await this.db.pool.query(`SELECT u.id,u.login,u.display_name,u.role,s.id AS "sessionId"
      FROM public.admin_sessions s JOIN public.admin_users u ON u.id=s.admin_id
      WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND u.active AND u.role='ADMIN'`,[tokenHash(raw)])).rows[0];
    return row ?? null;
  }
  async logout(id:string) { await this.db.pool.query('UPDATE public.admin_sessions SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL',[id]); return {ok:true}; }
}
@Injectable()
export class AdminTransportGuard implements CanActivate {
  constructor(private readonly config:ConfigService) {}
  canActivate(context:ExecutionContext) {
    if (this.config.get('NODE_ENV')==='production' && !context.switchToHttp().getRequest<Request>().secure) throw new ForbiddenException('HTTPS required');
    return true;
  }
}
@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly auth:AdminAuthService) {}
  async canActivate(context:ExecutionContext) {
    const req=context.switchToHttp().getRequest<AdminRequest>();
    const match=/^Bearer (\S+)$/i.exec(req.headers.authorization ?? '');
    const admin=match ? await this.auth.authenticate(match[1]) : null;
    if (!admin) throw new UnauthorizedException('Invalid authentication');
    req.admin=admin; return true;
  }
}
@Controller('admin/auth')
@UseGuards(AdminTransportGuard)
export class AdminAuthController {
  constructor(private readonly auth:AdminAuthService) {}
  @Post('login') login(@Body() body:unknown,@Req() req:Request) { return this.auth.login(body,req.ip ?? req.socket.remoteAddress ?? 'unknown'); }
  @Post('logout') @UseGuards(AdminGuard) logout(@Req() req:AdminRequest) { return this.auth.logout(req.admin.sessionId); }
  @Get('me') @UseGuards(AdminGuard) me(@Req() req:AdminRequest) { const {sessionId,...admin}=req.admin; return admin; }
}
