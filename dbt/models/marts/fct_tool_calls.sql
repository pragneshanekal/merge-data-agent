select
    call_id,
    customer_id,
    agent_id,
    tool_pack,
    connector,
    tool_name,
    tool_kind,
    status,
    latency_ms,
    credits,
    called_at,
    called_at::date as call_date
from {{ ref('stg_agent_handler__tool_calls') }}
