with customers as (
    select * from {{ ref('stg_app__customers') }}
    where not is_internal
),

current_plan as (
    select customer_id, plan
    from {{ ref('stg_billing__subscriptions') }}
    where valid_to is null
),

products as (
    select
        customer_id,
        bool_or(product = 'unified')                                  as uses_unified,
        bool_or(product = 'agent_handler')                            as uses_agent_handler,
        bool_or(product = 'gateway')                                  as uses_gateway,
        min(activated_at) filter (where product = 'agent_handler')    as agent_handler_activated_on,
        min(activated_at) filter (where product = 'gateway')          as gateway_activated_on
    from {{ ref('stg_app__product_activations') }}
    group by customer_id
)

select
    c.customer_id,
    c.customer_name,
    c.primary_use_case,
    p.plan                                       as current_plan,
    crm.segment,
    crm.region,
    crm.owner_name                               as account_owner,
    crm.sf_account_id,
    c.created_at::date                           as customer_since,
    coalesce(pr.uses_unified, false)             as uses_unified,
    coalesce(pr.uses_agent_handler, false)       as uses_agent_handler,
    coalesce(pr.uses_gateway, false)             as uses_gateway,
    pr.agent_handler_activated_on,
    pr.gateway_activated_on
from customers c
left join current_plan p using (customer_id)
left join {{ ref('stg_crm__accounts') }} crm using (customer_id)
left join products pr using (customer_id)
