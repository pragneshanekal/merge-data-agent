"""Build the serving database: gold tables + the metadata layer the agent reads.

Inputs:  warehouse/merge.duckdb (after dbt build), dbt/target/{manifest,catalog,build_run_results}.json,
         metadata/metrics.yml, metadata/glossary.yml
Output:  app/data/merge.duckdb  (gold tables + meta_* tables only; no raw or staging)

The metadata layer is a set of ordinary tables the agent can query or join to:
  meta_tables, meta_columns, meta_relationships, meta_metrics, meta_glossary,
  meta_data_quality, meta_tests

Before writing anything this script checks the documentation against the data
and fails (exit 1) if they disagree. Each check compares two independently
produced artifacts, so each can fail:
  1. every gold column has a description; every documented column exists
  2. every low-cardinality text column declares allowed_values (or is marked
     free_text), and the data contains no value outside them
  3. every declared join resolves, and many_to_one joins really are unique on the "one" side
  4. every metric's model, time column, dimensions and expression resolve
  5. every glossary mapping points at a real metric, table or column
"""

from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import duckdb
import yaml

ROOT = Path(__file__).resolve().parents[1]
WAREHOUSE = ROOT / "warehouse" / "merge.duckdb"
TARGET = ROOT / "dbt" / "target"
SERVING = ROOT / "app" / "data" / "merge.duckdb"
GOLD_SCHEMA = "marts"
CATEGORICAL_MAX_DISTINCT = 12
ID_LIKE_SUFFIXES = ("_id", "_slug")

errors: list[str] = []


def err(msg: str):
    errors.append(msg)


def load_json(name):
    return json.loads((TARGET / name).read_text())


def main() -> int:
    manifest = load_json("manifest.json")
    catalog = load_json("catalog.json")
    run_results = load_json("build_run_results.json")
    metrics_doc = yaml.safe_load((ROOT / "metadata" / "metrics.yml").read_text())
    glossary_doc = yaml.safe_load((ROOT / "metadata" / "glossary.yml").read_text())

    con = duckdb.connect(str(WAREHOUSE), read_only=True)

    # ------------------------------------------------------------ gold models
    models = {
        n["name"]: n
        for n in manifest["nodes"].values()
        if n["resource_type"] == "model" and n["schema"] == GOLD_SCHEMA
    }
    cat_nodes = {n["metadata"]["name"]: n for n in catalog["nodes"].values() if n["metadata"]["schema"] == GOLD_SCHEMA}

    tables, columns = [], []
    for name, node in sorted(models.items()):
        meta = node.get("meta") or node.get("config", {}).get("meta", {})
        cat_cols = cat_nodes[name]["columns"]
        doc_cols = node["columns"]
        pk = meta.get("primary_key", [])
        time_col = meta.get("time_column")
        row_count = con.execute(f"select count(*) from {GOLD_SCHEMA}.{name}").fetchone()[0]
        min_d = max_d = None
        if time_col:
            min_d, max_d = con.execute(f"select min({time_col}), max({time_col}) from {GOLD_SCHEMA}.{name}").fetchone()
        if not node.get("description"):
            err(f"{name}: model has no description")
        for k in ("grain", "primary_key", "owner"):
            if k not in meta:
                err(f"{name}: meta.{k} missing")
        tables.append((name, node.get("description", "").strip(), meta.get("grain"), pk, time_col,
                       meta.get("owner"), row_count, min_d, max_d))

        for col in doc_cols:
            if col.lower() not in {c.lower() for c in cat_cols}:
                err(f"{name}.{col}: documented but not in the built table")
        for cname, c in sorted(cat_cols.items(), key=lambda kv: kv[1]["index"]):
            doc = doc_cols.get(cname, {})
            desc = (doc.get("description") or "").strip()
            if not desc:
                err(f"{name}.{cname}: no description")
            col_meta = doc.get("meta") or doc.get("config", {}).get("meta", {}) or {}
            allowed = col_meta.get("allowed_values")
            dtype = c["type"]
            q = f'"{cname}"'
            examples = [r[0] for r in con.execute(
                f"select distinct {q}::varchar from {GOLD_SCHEMA}.{name} where {q} is not null limit 3").fetchall()]
            if dtype.upper() == "VARCHAR":
                distinct = [r[0] for r in con.execute(
                    f"select distinct {q} from {GOLD_SCHEMA}.{name} where {q} is not null").fetchall()]
                if allowed is not None:
                    extra = sorted(set(distinct) - set(allowed))
                    if extra:
                        err(f"{name}.{cname}: data has values not in allowed_values: {extra}")
                elif (len(distinct) <= CATEGORICAL_MAX_DISTINCT and not cname.endswith(ID_LIKE_SUFFIXES)
                      and not col_meta.get("free_text")):
                    err(f"{name}.{cname}: categorical ({len(distinct)} distinct values) but no allowed_values: {sorted(distinct)}")
            columns.append((name, cname, c["index"], dtype, desc, allowed, cname in pk, examples))

    # ------------------------------------------------------------ relationships
    tested_rels = set()
    for n in manifest["nodes"].values():
        if n["resource_type"] == "test" and n.get("test_metadata", {}).get("name") == "relationships":
            kw = n["test_metadata"]["kwargs"]
            model = n["attached_node"].split(".")[-1]
            to = kw["to"].split("'")[1]
            tested_rels.add((model, kw["column_name"], to, kw["field"]))

    rels = []
    col_set = {(t, c) for t, c, *_ in columns}
    for name, node in sorted(models.items()):
        meta = node.get("meta") or {}
        for j in meta.get("joins", []):
            to, key, card = j["to"], j["key"], j["cardinality"]
            if (name, key) not in col_set or (to, key) not in col_set:
                err(f"{name} -> {to}: join key {key} missing on one side")
                continue
            if card == "many_to_one":
                n_rows, n_keys = con.execute(
                    f"select count(*), count(distinct {key}) from {GOLD_SCHEMA}.{to}").fetchone()
                if n_rows != n_keys:
                    err(f"{name} -> {to}: declared many_to_one but {to}.{key} is not unique")
            orphans = con.execute(
                f"select count(*) from {GOLD_SCHEMA}.{name} f where f.{key} is not null "
                f"and not exists (select 1 from {GOLD_SCHEMA}.{to} t where t.{key} = f.{key})").fetchone()[0]
            rels.append((name, key, to, key, card, orphans, (name, key, to, key) in tested_rels))

    # ------------------------------------------------------------ metrics
    dims = metrics_doc["dimensions"]
    metric_rows = []
    rel_lookup = {(r[0], r[2]): r[1] for r in rels}
    for m in metrics_doc["metrics"]:
        mname, model = m["name"], m["model"]
        if model not in models:
            err(f"metric {mname}: model {model} does not exist")
            continue
        if (model, m["time_column"]) not in col_set:
            err(f"metric {mname}: time column {m['time_column']} not in {model}")
        if m["aggregation"] not in ("flow", "snapshot"):
            err(f"metric {mname}: aggregation must be flow or snapshot")
        for d in m["dimensions"]:
            spec = dims.get(d)
            if spec is None:
                err(f"metric {mname}: dimension {d} is not registered")
            elif "join" in spec:
                if (model, spec["join"]) not in rel_lookup:
                    err(f"metric {mname}: dimension {d} needs a declared join {model} -> {spec['join']}")
                elif (spec["join"], spec["column"]) not in col_set:
                    err(f"metric {mname}: dimension {d} column {spec['join']}.{spec['column']} missing")
            elif (model, spec["column"]) not in col_set:
                err(f"metric {mname}: dimension {d} column {spec['column']} not in {model}")
        try:
            con.execute(f"select {m['expression']} from {GOLD_SCHEMA}.{model} limit 0")
        except duckdb.Error as e:
            err(f"metric {mname}: expression does not run: {e}")
        metric_rows.append((mname, m["label"], " ".join(m["description"].split()), m["owner"], m["unit"], model,
                            m["time_column"], m["aggregation"], m["expression"], m["dimensions"]))
    metric_names = {r[0] for r in metric_rows}

    # ------------------------------------------------------------ glossary
    gloss_rows = []
    for t in glossary_doc["terms"]:
        typ, target = t["maps_to_type"], t.get("maps_to")
        ok = (
            (typ == "metric" and target in metric_names)
            or (typ == "table" and target in models)
            or (typ == "column" and target and tuple(target.split(".", 1)) in col_set)
            or (typ == "none" and target is None)
        )
        if not ok:
            err(f"glossary '{t['term']}': {typ} {target} does not exist")
        gloss_rows.append((t["term"], t.get("synonyms", []), typ, target, " ".join((t.get("guidance") or "").split())))

    # ------------------------------------------------------------ data quality from dbt build
    test_rows = []
    nodes = manifest["nodes"]
    for r in run_results["results"]:
        n = nodes.get(r["unique_id"])
        if not n or n["resource_type"] != "test":
            continue
        attached = (n.get("attached_node") or "").split(".")[-1]
        cfg = n.get("config", {})
        test_rows.append((n["name"], attached, n.get("column_name"), r["status"], r.get("failures") or 0,
                          " ".join(((cfg.get("meta") or {}).get("fails_when") or "").split()), cfg.get("severity")))
    built_at = run_results["metadata"]["generated_at"]

    # ------------------------------------------------------------ fail or write
    if errors:
        print("Metadata checks FAILED:")
        for e in errors:
            print("  -", e)
        return 1

    SERVING.parent.mkdir(parents=True, exist_ok=True)
    if SERVING.exists():
        SERVING.unlink()
    con.close()
    out = duckdb.connect(str(SERVING))
    out.execute(f"attach '{WAREHOUSE}' as wh (read_only)")
    for name in models:
        out.execute(f"create table {name} as select * from wh.{GOLD_SCHEMA}.{name}")
    out.execute("detach wh")

    out.execute("""create table meta_tables (table_name varchar, description varchar, grain varchar,
        primary_key varchar[], time_column varchar, owner varchar, row_count bigint, min_date date, max_date date)""")
    out.executemany("insert into meta_tables values (?,?,?,?,?,?,?,?,?)", tables)
    out.execute("""create table meta_columns (table_name varchar, column_name varchar, ordinal integer,
        data_type varchar, description varchar, allowed_values varchar[], is_primary_key boolean, example_values varchar[])""")
    out.executemany("insert into meta_columns values (?,?,?,?,?,?,?,?)", columns)
    out.execute("""create table meta_relationships (from_table varchar, from_column varchar, to_table varchar,
        to_column varchar, cardinality varchar, orphan_rows bigint, enforced_by_test boolean)""")
    out.executemany("insert into meta_relationships values (?,?,?,?,?,?,?)", rels)
    out.execute("""create table meta_metrics (metric_name varchar, label varchar, description varchar, owner varchar,
        unit varchar, model varchar, time_column varchar, aggregation varchar, expression varchar, dimensions varchar[])""")
    out.executemany("insert into meta_metrics values (?,?,?,?,?,?,?,?,?,?)", metric_rows)
    out.execute("""create table meta_dimensions (dimension_name varchar, join_table varchar, column_name varchar, description varchar)""")
    out.executemany("insert into meta_dimensions values (?,?,?,?)",
                    [(k, v.get("join"), v["column"], v["description"]) for k, v in dims.items()])
    out.execute("""create table meta_glossary (term varchar, synonyms varchar[], maps_to_type varchar,
        maps_to varchar, guidance varchar)""")
    out.executemany("insert into meta_glossary values (?,?,?,?,?)", gloss_rows)
    out.execute("""create table meta_tests (test_name varchar, table_name varchar, column_name varchar,
        status varchar, failures bigint, fails_when varchar, severity varchar)""")
    out.executemany("insert into meta_tests values (?,?,?,?,?,?,?)", test_rows)
    out.execute(f"""create table meta_data_quality as
        select t.table_name, t.max_date as latest_data_date,
               count(x.test_name) as tests_total,
               count(*) filter (where x.status = 'pass') as tests_passed,
               count(*) filter (where x.status = 'warn') as tests_warned,
               count(*) filter (where x.status in ('fail', 'error')) as tests_failed,
               timestamp '{built_at[:19].replace('T', ' ')}' as built_at
        from meta_tables t left join meta_tests x using (table_name)
        group by all order by 1""")
    out.execute("checkpoint")
    out.close()
    print(f"serving db: {SERVING.relative_to(ROOT)}  "
          f"({len(models)} gold tables, {len(columns)} columns, {len(rels)} joins, "
          f"{len(metric_rows)} metrics, {len(gloss_rows)} glossary terms, {len(test_rows)} tests)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
