with source as (
    select * from {{ source('raw', 'app_linked_account_events') }}
),

-- CDC re-delivers events: keep the first load of each event_id.
deduped as (
    select *
    from source
    qualify row_number() over (partition by event_id order by cast(_loaded_at as timestamp)) = 1
)

select
    d.event_id,
    cast(d.lsn as bigint)                         as lsn,
    d.linked_account_id,
    d.customer_id,
    -- Unknown spellings fall through unmapped so the relationship test can catch them.
    coalesce(l.integration_slug, lower(trim(d.integration_slug))) as integration_slug,
    cast(d.is_test_account as boolean)            as is_test_account,
    lower(d.status)                               as status,
    cast(d.event_ts as timestamp)                 as event_ts
from deduped d
left join {{ ref('stg_integration_lookup') }} l
    on regexp_replace(lower(d.integration_slug), '[^a-z]', '', 'g') = l.match_key
