select
    customer_id,
    product,
    cast(activated_at as date) as activated_at
from {{ source('raw', 'app_product_activations') }}
