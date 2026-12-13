select
    subscription_id,
    customer_id,
    plan,
    cast(valid_from as date) as valid_from,
    cast(valid_to as date)   as valid_to
from {{ source('raw', 'billing_subscriptions') }}
