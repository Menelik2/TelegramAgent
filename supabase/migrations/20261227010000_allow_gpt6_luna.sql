-- Add the current low-cost GPT-6 model to the dashboard's OpenAI allowlist.
alter table public.agent_ai_settings
  drop constraint if exists agent_ai_settings_model_provider_check;

alter table public.agent_ai_settings
  add constraint agent_ai_settings_model_provider_check check (
    (provider = 'gemini' and model in ('gemini-2.5-flash-lite', 'gemini-2.5-flash'))
    or
    (provider = 'openai' and model in ('gpt-6-luna', 'gpt-4o-mini', 'gpt-4o'))
  );
