with events as (
    select * from {{ ref('stg_app__linked_account_events') }}
)

select
    e.linked_account_id,
    any_value(e.customer_id)                                   as customer_id,
    any_value(e.integration_slug)                              as integration_slug,
    any_value(i.integration_category)                          as integration_category,
    bool_or(e.is_test_account)                                 as is_test_account,
    min(e.event_ts)                                            as created_at,
    min(e.event_ts) filter (where e.status = 'complete')       as first_linked_at,
    max(e.event_ts) filter (where e.status = 'deleted')        as deleted_at,
    arg_max(e.status, e.lsn)                                   as current_status
from events e
left join {{ ref('dim_integration') }} i using (integration_slug)
group by e.linked_account_id
