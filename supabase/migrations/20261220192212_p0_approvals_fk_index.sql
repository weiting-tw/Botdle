-- Covering index for approvals (workspace_id, request_message_id) foreign key
-- (flagged by the performance advisor: unindexed_foreign_keys).
create index approvals_request_message_idx
  on public.approvals (workspace_id, request_message_id);
