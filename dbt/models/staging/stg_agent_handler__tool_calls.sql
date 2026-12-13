-- Production traffic only. Sandbox calls (including Merge's own internal org) are excluded
-- by the environment flag, not by a customer list.
select
    call_id,
    customer_id,
    agent_id,
    tool_pack,
    connector,
    tool_name,
    tool_kind,
    status,
    cast(latency_ms as integer)    as latency_ms,
    cast(credits as integer)       as credits,
    cast(called_at as timestamp)   as called_at
from {{ source('raw', 'agent_handler_tool_calls') }}
where environment = 'production'
