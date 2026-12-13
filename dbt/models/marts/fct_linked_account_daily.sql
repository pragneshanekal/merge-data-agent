-- Daily snapshot: one row per linked account per day it exists (not deleted).
-- Status is the status at the END of the day. This is a semi-additive fact:
-- counts can be compared across days but never summed across days.
with spine as (
    select unnest(generate_series(date '{{ var("window_start") }}', date '{{ var("window_end") }}', interval 1 day))::date as date_day
),

intervals as (
    select * from {{ ref('int_linked_account_status_intervals') }}
    where status <> 'deleted'
)

select
    s.date_day,
    i.linked_account_id,
    i.customer_id,
    i.integration_slug,
    d.integration_category,
    i.status,
    i.is_test_account,
    i.status in ('complete', 'relink_needed') and not i.is_test_account   as is_billable,
    i.status = 'complete' and not i.is_test_account                       as is_healthy
from spine s
join intervals i
    -- half-open interval [valid_from, valid_to) must contain the end-of-day instant
    on i.valid_from < s.date_day + interval 1 day
   and (i.valid_to is null or i.valid_to >= s.date_day + interval 1 day)
left join {{ ref('dim_integration') }} d using (integration_slug)
