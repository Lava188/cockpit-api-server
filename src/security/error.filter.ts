import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import type { Response } from 'express';
@Catch()
export class SafeErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) { res.destroy(); return; }
    const parserStatus = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
    const status = error instanceof HttpException ? error.getStatus() : [400,413,415].includes(parserStatus) ? parserStatus : 503;
    const admin = host.switchToHttp().getRequest<{url:string}>().url.startsWith('/admin/');
    const messages: Record<number,string> = { 400:'Invalid request', 401:'Invalid API key', 403:'Forbidden', 404:'Not found', 405:'Method not allowed', 413:'Request body too large', 415:'Unsupported content type', 429:'Rate limit exceeded' };
    res.status(status).json({error:{message:admin && status===401 ? 'Invalid authentication' : status===409 ? 'Resource conflict' : messages[status] ?? 'Service unavailable',type:status===429?'rate_limit_error':status===401?'authentication_error':'gateway_error'}});
  }
}
