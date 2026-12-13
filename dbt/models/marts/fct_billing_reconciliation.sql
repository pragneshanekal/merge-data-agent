-- Compares the accounts the billing system invoiced for Unified with the
-- billable accounts the warehouse counts at month end.
with modeled as (
    select
        customer_id,
        date_trunc('month', date_day)::date        as invoice_month,
        count(*) filter (where is_billable)        as billable_accounts
    from {{ ref('fct_linked_account_daily') }}
    where date_day = last_day(date_day)
    group by all
),

invoiced as (
    select customer_id, invoice_month, quantity, amount_usd
    from {{ ref('fct_invoice_lines') }}
    where product = 'unified'
)

select
    i.customer_id,
    i.invoice_month,
    i.quantity                                       as invoiced_accounts,
    coalesce(m.billable_accounts, 0)                 as modeled_billable_accounts,
    i.quantity - coalesce(m.billable_accounts, 0)    as account_difference,
    i.amount_usd                                     as invoiced_amount_usd
from invoiced i
left join modeled m using (customer_id, invoice_month)
