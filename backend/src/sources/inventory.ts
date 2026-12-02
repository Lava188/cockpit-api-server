// Derived from immutable assignment history; availability is for a fresh Customer.
export function inventoryAvailability(alias='s', asOf='statement_timestamp()') {
  return `(${alias}.status='ACTIVE' AND (${alias}.expires_at IS NULL OR ${alias}.expires_at>${asOf})
    AND ${alias}.base_url=ANY($1::text[])
    AND NOT EXISTS(SELECT 1 FROM public.source_assignments h WHERE h.source_id=${alias}.id))`;
}
export function inventoryState(alias='s', asOf='statement_timestamp()') {
  const history=`SELECT 1 FROM public.source_assignments h WHERE h.source_id=${alias}.id`;
  const active=`${history} AND h.ended_at IS NULL`;
  return `EXISTS(${active}) AS assigned, EXISTS(${history}) AS ever_assigned,
    (SELECT count(DISTINCT h.client_id)>1 FROM public.source_assignments h WHERE h.source_id=${alias}.id) AS history_conflict,
    CASE WHEN EXISTS(${active}) THEN 'CURRENTLY_ASSIGNED' WHEN EXISTS(${history}) THEN 'PREVIOUSLY_ASSIGNED' ELSE 'NEVER_ASSIGNED' END AS allocation_state,
    ${inventoryAvailability(alias,asOf)} AS available`;
}
