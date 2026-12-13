select
    issue_id,
    linked_account_id,
    issue_type,
    cast(opened_at as timestamp)   as opened_at,
    cast(resolved_at as timestamp) as resolved_at
from {{ source('raw', 'app_issues') }}
