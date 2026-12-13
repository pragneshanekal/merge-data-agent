PY := .venv/bin/python
DBT := ../.venv/bin/dbt

.PHONY: setup data dbt serving prove eval-engine all

setup:            ## Python env + Node deps
	uv venv -q .venv && uv pip install -q --python .venv/bin/python -r requirements.txt
	cd app && npm install

data:             ## synthetic raw sources -> warehouse/merge.duckdb
	$(PY) generator/generate.py

dbt:              ## staging + gold models and tests, then the catalog
	cd dbt && $(DBT) build --profiles-dir . && cp target/run_results.json target/build_run_results.json && $(DBT) docs generate --profiles-dir .

serving:          ## metadata checks + app/data/merge.duckdb (gold + meta_* tables)
	$(PY) scripts/build_serving.py

prove:            ## show every dbt test guards a defect present in its input
	$(PY) scripts/check_tests_can_fail.py

eval-engine:      ## governed metrics vs independent SQL (no API key needed)
	cd app && npm run eval:engine

all: data dbt serving prove eval-engine
