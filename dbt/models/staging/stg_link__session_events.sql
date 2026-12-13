with deduped as (
    select *
    from {{ source('raw', 'link_session_events') }}
    qualify row_number() over (partition by event_id order by event_ts) = 1
)

select
    d.event_id,
    d.session_id,
    d.customer_id,
    d.step,
    case d.step
        when 'opened' then 1
        when 'integration_selected' then 2
        when 'credentials_submitted' then 3
        when 'linked' then 4
        when 'first_sync_complete' then 5
    end                                           as step_rank,
    coalesce(l.integration_slug, lower(trim(d.integration_slug))) as integration_slug,
    d.linked_account_id,
    d.error_code,
    cast(d.event_ts as timestamp)                 as event_ts
from deduped d
left join {{ ref('stg_integration_lookup') }} l
    on regexp_replace(lower(d.integration_slug), '[^a-z]', '', 'g') = l.match_key
