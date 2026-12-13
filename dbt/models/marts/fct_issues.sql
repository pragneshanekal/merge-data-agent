select
    i.issue_id,
    i.linked_account_id,
    a.customer_id,
    a.integration_slug,
    a.integration_category,
    i.issue_type,
    i.opened_at,
    i.opened_at::date                                          as opened_date,
    i.resolved_at,
    i.resolved_at is null                                      as is_open,
    date_diff('minute', i.opened_at, i.resolved_at) / 60.0     as hours_to_resolve
from {{ ref('stg_app__issues') }} i
left join {{ ref('dim_linked_account') }} a using (linked_account_id)
