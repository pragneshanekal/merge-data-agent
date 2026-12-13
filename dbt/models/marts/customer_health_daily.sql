-- One row per Unified customer per day: connection health and sync reliability.
with spine as (
    select unnest(generate_series(date '{{ var("window_start") }}', date '{{ var("window_end") }}', interval 1 day))::date as date_day
),

customers as (
    select customer_id from {{ ref('dim_customer') }} where uses_unified
),

grid as (
    select s.date_day, c.customer_id from spine s cross join customers c
),

accounts as (
    select
        customer_id,
        date_day,
        count(*) filter (where is_billable)                                       as billable_accounts,
        count(*) filter (where is_healthy)                                        as healthy_accounts,
        count(*) filter (where status = 'relink_needed' and not is_test_account)  as relink_needed_accounts
    from {{ ref('fct_linked_account_daily') }}
    group by all
),

syncs as (
    select
        customer_id,
        run_date                                   as date_day,
        count(*)                                   as runs,
        count(*) filter (where status = 'failed')  as failed_runs
    from {{ ref('fct_sync_runs') }}
    where not is_test_account
    group by all
),

open_issues as (
    select g.customer_id, g.date_day, count(*) as open_issues
    from grid g
    join {{ ref('fct_issues') }} i
      on i.customer_id = g.customer_id
     and i.opened_at < g.date_day + interval 1 day
     and (i.resolved_at is null or i.resolved_at >= g.date_day + interval 1 day)
    group by all
),

joined as (
    select
        g.date_day,
        g.customer_id,
        coalesce(a.billable_accounts, 0)         as billable_accounts,
        coalesce(a.healthy_accounts, 0)          as healthy_accounts,
        coalesce(a.relink_needed_accounts, 0)    as relink_needed_accounts,
        coalesce(s.runs, 0)                      as runs,
        coalesce(s.failed_runs, 0)               as failed_runs,
        coalesce(o.open_issues, 0)               as open_issues
    from grid g
    left join accounts a using (customer_id, date_day)
    left join syncs s using (customer_id, date_day)
    left join open_issues o using (customer_id, date_day)
)

select
    date_day,
    customer_id,
    billable_accounts,
    healthy_accounts,
    relink_needed_accounts,
    relink_needed_accounts / nullif(billable_accounts, 0)                   as relink_needed_share,
    sum(runs) over w7                                                       as sync_runs_7d,
    sum(failed_runs) over w7                                                as failed_sync_runs_7d,
    sum(failed_runs) over w7 / nullif(sum(runs) over w7, 0)                 as sync_failure_rate_7d,
    open_issues
from joined
window w7 as (partition by customer_id order by date_day rows between 6 preceding and current row)
