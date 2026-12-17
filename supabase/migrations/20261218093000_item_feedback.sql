-- 20261218093000_item_feedback.sql
-- One current feedback row per owner chat, item and module.
-- Additive and safe to re-run. Server access only: RLS enabled, no policies.

create table if not exists public.item_feedback (
  id uuid primary key default gen_random_uuid(),
  chat_id bigint not null,
  item_id uuid not null references public.items (id) on delete cascade,
  module text not null,
  verdict text not null,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint item_feedback_chat_item_module_key unique (chat_id, item_id, module),
  constraint item_feedback_module_allowed check (module in ('earning', 'career', 'news')),
  constraint item_feedback_verdict_allowed check (verdict in ('useful', 'not_interested', 'wrong', 'expired')),
  constraint item_feedback_note_length check (note is null or char_length(note) <= 300)
);

create index if not exists item_feedback_module_verdict_idx
  on public.item_feedback (module, verdict);
create index if not exists item_feedback_chat_updated_idx
  on public.item_feedback (chat_id, updated_at desc);

drop trigger if exists item_feedback_set_updated_at on public.item_feedback;
create trigger item_feedback_set_updated_at
  before update on public.item_feedback
  for each row execute function public.set_updated_at();

alter table public.item_feedback enable row level security;
grant select, insert, update, delete on public.item_feedback to service_role;
