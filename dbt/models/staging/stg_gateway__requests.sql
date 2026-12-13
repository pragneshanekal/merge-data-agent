with deduped as (
    select *
    from {{ source('raw', 'gateway_requests') }}
    where environment = 'production'
    -- client retries are logged twice under one request_id
    qualify row_number() over (partition by request_id order by requested_at) = 1
)

select
    request_id,
    customer_id,
    requested_model,
    served_model,
    provider,
    cast(is_failover as boolean)               as is_failover,
    cast(is_byok as boolean)                   as is_byok,
    cast(input_tokens as bigint)               as input_tokens,
    cast(output_tokens as bigint)              as output_tokens,
    cast(provider_list_cost_usd as double)     as provider_list_cost_usd,
    cast(merge_cogs_usd as double)             as merge_cogs_usd,
    cast(billed_usd as double)                 as billed_usd,
    cast(latency_ms as integer)                as latency_ms,
    cast(requested_at as timestamp)            as requested_at
from deduped
