import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { NativeAgentCompatibilityError } from '../protocol/native-agent.js';
import { DuplicateSourceError, SourceImportError } from '../sources/import-validation.js';
import { AdminActionConflict, TelegramRetryConflict, telegramRetryErrors } from '../admin/mutation.js';
import { ProcurementRefusal } from '../procurement/errors.js';
import type { Response } from 'express';
const accessStatus = {
  internal_scope_request_limit:400, gateway_maintenance:503, source_model_list_unavailable:503, gateway_overloaded:429, payload_too_large:413,
  subscription_access_denied:403, subscription_access_changed:403,
  customer_unavailable:403, api_key_unavailable:401, entitlement_revoked:403, entitlement_inactive:403,
  entitlement_expired:403, allocation_unavailable:503, model_unauthorized:403,
  unsupported_protocol:400, source_expired:503, source_unavailable:503, source_revision_changed:503,
} as const;

const adminConflictMessages = {
  customer_disabled: 'Enable the customer before issuing an API key.',
  entitlement_outside_customer: 'The preferred subscription is outside this customer?s account.',
  grant_customer_disabled: 'Enable this customer before granting a subscription.',
  grant_package_unavailable: 'This package is no longer available for a new grant.',
  grant_source_unavailable: 'The Source is no longer eligible. Review the allowance, profile, validity and assignment.',
  grant_selected_source_unavailable: 'The selected Source was claimed or is no longer eligible. Choose another eligible Source.',
  source_restore_unavailable: 'The Source can no longer be restored to its existing allocation. Review access and eligibility.',
  package_key_scope: 'The scope of a restricted package key is fixed.',
};

export class GatewayAccessError extends HttpException {
  constructor(readonly code: keyof typeof accessStatus) { super(code,accessStatus[code]); }
}

@Catch()
export class SafeErrorFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    if (res.headersSent) { res.destroy(); return; }
    const parserStatus = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
    const status = error instanceof HttpException ? error.getStatus() : [400,413,415].includes(parserStatus) ? parserStatus : 503;
    const admin = host.switchToHttp().getRequest<{url:string}>().url.startsWith('/admin/');
    const messages: Record<number,string> = { 400:'Invalid request', 401:'Invalid API key', 403:'Forbidden', 404:'Not found', 405:'Method not allowed', 413:'Request body too large', 415:'Unsupported content type', 429:'Rate limit exceeded' };
    const safeCode=error instanceof GatewayAccessError ? (error.code==='gateway_maintenance' ? undefined : error.code)
      : admin && error instanceof SourceImportError ? error.code
      : admin && error instanceof AdminActionConflict ? error.reason
      : admin && error instanceof TelegramRetryConflict ? error.reason
      : admin && error instanceof ProcurementRefusal ? error.code
      : !admin && error instanceof NativeAgentCompatibilityError ? 'unsupported_responses_request'
      : !admin && status===413 ? 'payload_too_large' : undefined;
    const validation=!admin && error instanceof NativeAgentCompatibilityError ? error : undefined;
    const detail=admin && error instanceof SourceImportError ? error.publicMessage
      : admin && error instanceof AdminActionConflict ? adminConflictMessages[error.reason]
      : admin && error instanceof TelegramRetryConflict ? telegramRetryErrors[error.reason]
      : admin && error instanceof ProcurementRefusal ? error.publicMessage : validation?.detail;
    res.status(status).json({error:{...(safeCode && {code:safeCode}),...(admin && error instanceof DuplicateSourceError && {source:error.source}),...(validation?.param && {param:validation.param}),message:detail ?? (admin && status===401 ? 'Invalid authentication' : status===409 ? 'Resource conflict' : messages[status] ?? 'Service unavailable'),type:status===429?'rate_limit_error':status===401?'authentication_error':'gateway_error'}});
  }
}
