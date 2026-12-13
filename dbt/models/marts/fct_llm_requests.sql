select
    request_id,
    customer_id,
    requested_model,
    served_model,
    provider,
    is_failover,
    is_byok,
    input_tokens,
    output_tokens,
    input_tokens + output_tokens        as total_tokens,
    provider_list_cost_usd,
    merge_cogs_usd,
    billed_usd,
    billed_usd - merge_cogs_usd         as net_revenue_usd,
    latency_ms,
    requested_at,
    requested_at::date                  as request_date
from {{ ref('stg_gateway__requests') }}
