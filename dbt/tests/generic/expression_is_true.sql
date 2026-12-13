{# Returns the rows where the expression is false. `where_clause` narrows the rows checked. #}
{% test expression_is_true(model, expression, where_clause='1=1', column_name=none) %}
select *
from {{ model }}
where ({{ where_clause }}) and not ({{ expression }})
{% endtest %}
