select
    invoice_line_id,
    customer_id,
    invoice_month,
    product,
    plan,
    quantity,
    amount_usd,
    issued_at
from {{ ref('stg_billing__invoice_lines') }}
