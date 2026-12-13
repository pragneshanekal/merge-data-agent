select
    invoice_line_id,
    customer_id,
    cast(invoice_month as date)       as invoice_month,
    product,
    plan,
    cast(quantity as bigint)          as quantity,
    cast(amount_usd as double)        as amount_usd,
    cast(issued_at as timestamp)      as issued_at
from {{ source('raw', 'billing_invoice_lines') }}
