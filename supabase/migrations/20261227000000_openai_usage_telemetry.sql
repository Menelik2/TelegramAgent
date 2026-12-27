-- Privacy-preserving OpenAI usage telemetry for cost monitoring.
-- Never store prompts, completions, Telegram IDs, or API keys here.
create table if not exists public.agent_ai_usage (
  id bigint generated always as identity primary key,
  provider text not null check (provider = 'openai'),
  model text not null,
  input_tokens bigint not null default 0 check (input_tokens >= 0),
  output_tokens bigint not null default 0 check (output_tokens >= 0),
  estimated_cost_usd numeric(12, 8) not null default 0 check (estimated_cost_usd >= 0),
  created_at timestamptz not null default now()
);

create index if not exists agent_ai_usage_created_at_idx
  on public.agent_ai_usage (created_at desc);

alter table public.agent_ai_usage enable row level security;
-- No anon/authenticated policies. The server accesses this table with the
-- Supabase service-role key; dashboard usage endpoints can be added separately.
