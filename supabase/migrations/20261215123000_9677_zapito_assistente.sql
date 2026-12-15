-- manifest: Tabelas do Assistente Zapito (zapito_conversations, zapito_messages, zapito_action_proposals) com RLS por organização e usuário

create table if not exists public.zapito_conversations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null default 'Nova conversa',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz null
);

create index if not exists idx_zapito_conversations_org_user_updated
  on public.zapito_conversations (organization_id, user_id, updated_at desc)
  where archived_at is null;

alter table public.zapito_conversations enable row level security;

drop policy if exists tenant_isolation_zapito_conversations_all on public.zapito_conversations;
create policy tenant_isolation_zapito_conversations_all
  on public.zapito_conversations
  for all
  to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  );

create table if not exists public.zapito_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  conversation_id uuid not null references public.zapito_conversations(id) on delete cascade,
  role text not null check (role in ('user', 'assistant', 'system')),
  content text not null,
  tool_calls jsonb null,
  feedback text null check (feedback in ('up', 'down')),
  model text null,
  tokens_in integer null,
  tokens_out integer null,
  created_at timestamptz not null default now()
);

create index if not exists idx_zapito_messages_conv_created
  on public.zapito_messages (conversation_id, created_at asc);

create index if not exists idx_zapito_messages_org
  on public.zapito_messages (organization_id, created_at desc);

alter table public.zapito_messages enable row level security;

drop policy if exists tenant_isolation_zapito_messages_all on public.zapito_messages;
create policy tenant_isolation_zapito_messages_all
  on public.zapito_messages
  for all
  to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
    and exists (
      select 1
      from public.zapito_conversations c
      where c.id = zapito_messages.conversation_id
        and c.organization_id = zapito_messages.organization_id
        and c.user_id = (select auth.uid())
    )
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and exists (
      select 1
      from public.zapito_conversations c
      where c.id = zapito_messages.conversation_id
        and c.organization_id = zapito_messages.organization_id
        and c.user_id = (select auth.uid())
    )
  );

create table if not exists public.zapito_action_proposals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  conversation_id uuid not null references public.zapito_conversations(id) on delete cascade,
  message_id uuid null references public.zapito_messages(id) on delete set null,
  user_id uuid not null references auth.users(id) on delete cascade,
  action_type text not null,
  title text not null,
  summary text not null,
  payload_json jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'approved', 'executing', 'executed', 'rejected', 'failed', 'expired')),
  result_json jsonb null,
  error_message text null,
  approved_at timestamptz null,
  executed_at timestamptz null,
  expires_at timestamptz not null default (now() + interval '24 hours'),
  created_at timestamptz not null default now()
);

create index if not exists idx_zapito_proposals_org_user_status
  on public.zapito_action_proposals (organization_id, user_id, status, created_at desc);

create index if not exists idx_zapito_proposals_conv
  on public.zapito_action_proposals (conversation_id, created_at asc);

alter table public.zapito_action_proposals enable row level security;

drop policy if exists tenant_isolation_zapito_action_proposals_all on public.zapito_action_proposals;
create policy tenant_isolation_zapito_action_proposals_all
  on public.zapito_action_proposals
  for all
  to authenticated
  using (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and user_id = (select auth.uid())
  );
