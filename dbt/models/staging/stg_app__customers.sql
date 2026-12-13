select
    customer_id,
    organization_name                as customer_name,
    primary_use_case,
    cast(is_internal as boolean)     as is_internal,
    cast(created_at as timestamp)    as created_at
from {{ source('raw', 'app_customers') }}
