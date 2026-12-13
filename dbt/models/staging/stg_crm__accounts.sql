-- Salesforce keeps stale duplicate accounts for some customers; keep the most recently modified.
select
    sf_account_id,
    merge_customer_id as customer_id,
    account_name,
    owner_name,
    segment,
    region,
    cast(last_modified_at as timestamp) as last_modified_at
from {{ source('raw', 'crm_accounts') }}
qualify row_number() over (partition by merge_customer_id order by cast(last_modified_at as timestamp) desc) = 1
