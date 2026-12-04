import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Schema ↔ migration drift guard (D-28).
 *
 * The initial migration is written by hand because the Prisma engine is not
 * reachable in this build environment. That makes drift between
 * `schema.prisma` and `migrations/**` the single most likely way to ship a
 * database that cannot be created — so this test parses both and compares them
 * structurally: enums, tables, columns, types, nullability, primary keys,
 * unique constraints, indexes and foreign keys.
 *
 * It needs no database and no Prisma client, so it runs in every suite.
 * `prisma migrate deploy` runs for real in CI (`ci.yml` → `database` job).
 */

const SCHEMA_PATH = join(__dirname, '..', 'prisma', 'schema.prisma');
const MIGRATION_PATH = join(__dirname, '..', 'prisma', 'migrations', '0001_init', 'migration.sql');

// ───────────────────────────── schema parser ─────────────────────────────

interface SchemaField {
  name: string;
  type: string;
  optional: boolean;
  attributes: string;
  column: string;
}

interface SchemaModel {
  name: string;
  table: string;
  fields: SchemaField[];
  blocks: string[];
}

interface ParsedSchema {
  enums: Map<string, string[]>;
  models: Map<string, SchemaModel>;
}

const SCALARS = new Set([
  'String',
  'Int',
  'BigInt',
  'Float',
  'Decimal',
  'Boolean',
  'DateTime',
  'Json',
  'Bytes',
]);

function stripComment(line: string): string {
  let inString = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"') inString = !inString;
    if (!inString && char === '/' && line[index + 1] === '/') return line.slice(0, index);
  }
  return line;
}

function parseSchema(source: string): ParsedSchema {
  const enums = new Map<string, string[]>();
  const models = new Map<string, SchemaModel>();
  const lines = source.split('\n');

  for (let index = 0; index < lines.length; index += 1) {
    const line = stripComment(lines[index] ?? '').trim();

    const enumMatch = /^enum (\w+) \{/.exec(line);
    if (enumMatch) {
      const values: string[] = [];
      index += 1;
      while (index < lines.length && stripComment(lines[index] ?? '').trim() !== '}') {
        const value = stripComment(lines[index] ?? '').trim();
        if (value) values.push(value.split(/\s+/)[0] as string);
        index += 1;
      }
      enums.set(enumMatch[1] as string, values);
      continue;
    }

    const modelMatch = /^model (\w+) \{/.exec(line);
    if (!modelMatch) continue;

    const fields: SchemaField[] = [];
    const blocks: string[] = [];
    index += 1;
    while (index < lines.length && stripComment(lines[index] ?? '').trim() !== '}') {
      const body = stripComment(lines[index] ?? '').trim();
      index += 1;
      if (!body) continue;
      if (body.startsWith('@@')) {
        blocks.push(body);
        continue;
      }
      const field = /^(\w+)\s+([\w[\]]+)(\?)?\s*(.*)$/.exec(body);
      if (!field) throw new Error(`Unparsed schema field: ${body}`);
      const mapped = /@map\("(\w+)"\)/.exec(field[4] ?? '');
      fields.push({
        name: field[1] as string,
        type: field[2] as string,
        optional: field[3] === '?',
        attributes: field[4] ?? '',
        column: mapped?.[1] ?? (field[1] as string),
      });
    }

    const tableBlock = blocks.find((block) => block.startsWith('@@map('));
    const table =
      (tableBlock ? /@@map\("(\w+)"\)/.exec(tableBlock)?.[1] : null) ?? (modelMatch[1] as string);
    models.set(modelMatch[1] as string, { name: modelMatch[1] as string, table, fields, blocks });
  }

  return { enums, models };
}

function isRelation(field: SchemaField, models: Map<string, SchemaModel>): boolean {
  const base = field.type.replace(/\[\]$/, '');
  return models.has(base) && !SCALARS.has(base);
}

function sqlTypeOf(field: SchemaField, enums: Map<string, string[]>): string {
  const { type, attributes } = field;
  if (type.endsWith('[]')) {
    const base = type.slice(0, -2);
    return enums.has(base) ? `"${base}"[]` : 'TEXT[]';
  }
  if (enums.has(type)) return `"${type}"`;
  switch (type) {
    case 'String':
      if (attributes.includes('@db.Uuid')) return 'UUID';
      if (attributes.includes('@db.Date')) return 'DATE';
      return 'TEXT';
    case 'Int':
      return 'INTEGER';
    case 'BigInt':
      return attributes.includes('autoincrement()') ? 'BIGSERIAL' : 'BIGINT';
    case 'Float':
      return 'DOUBLE PRECISION';
    case 'Boolean':
      return 'BOOLEAN';
    case 'DateTime':
      return 'TIMESTAMP(3)';
    case 'Json':
      return 'JSONB';
    case 'Decimal': {
      const match = /@db\.Decimal\((\d+),\s*(\d+)\)/.exec(attributes);
      return match ? `DECIMAL(${match[1]},${match[2]})` : 'DECIMAL(65,30)';
    }
    default:
      throw new Error(`Unmapped scalar type: ${type}`);
  }
}

// ───────────────────────────── SQL parser ─────────────────────────────

interface SqlColumn {
  type: string;
  notNull: boolean;
  default: string | null;
}

interface ParsedSql {
  enums: Map<string, string[]>;
  tables: Map<string, Map<string, SqlColumn>>;
  primaryKeys: Map<string, string[]>;
  uniques: Map<string, string[][]>;
  indexes: Map<string, string[][]>;
  foreignKeys: Map<
    string,
    { columns: string[]; table: string; refColumns: string[]; onDelete: string | null }[]
  >;
}

function parseSql(source: string): ParsedSql {
  const enums = new Map<string, string[]>();
  const tables = new Map<string, Map<string, SqlColumn>>();
  const primaryKeys = new Map<string, string[]>();
  const uniques = new Map<string, string[][]>();
  const indexes = new Map<string, string[][]>();
  const foreignKeys = new Map<
    string,
    { columns: string[]; table: string; refColumns: string[]; onDelete: string | null }[]
  >();

  const enumBlocks = /CREATE TYPE "(\w+)" AS ENUM \(([\s\S]*?)\);/g;
  for (const match of source.matchAll(enumBlocks)) {
    const values = [...(match[2] ?? '').matchAll(/'([^']*)'/g)].map((value) => value[1] as string);
    enums.set(match[1] as string, values);
  }

  const tableBlocks = /CREATE TABLE "(\w+)" \(\n([\s\S]*?)\n\);/g;
  for (const match of source.matchAll(tableBlocks)) {
    const table = match[1] as string;
    const columns = new Map<string, SqlColumn>();
    const tableUniques: string[][] = [];

    for (const rawLine of (match[2] ?? '').split('\n')) {
      const line = rawLine.trim().replace(/,$/, '');
      if (!line) continue;

      const pk = /PRIMARY KEY \((.*)\)/.exec(line);
      if (pk) {
        primaryKeys.set(table, splitColumns(pk[1] as string));
        continue;
      }
      const unique = /(?:CONSTRAINT "\w+" )?UNIQUE \(([^)]*)\)/.exec(line);
      if (unique) {
        tableUniques.push(splitColumns(unique[1] as string));
        continue;
      }

      const column =
        /^"(\w+)" ([A-Z0-9_]+(?:\([0-9,]+\))?(?:\[\])?|"[A-Za-z]+"(?:\[\])?)( NOT NULL)?( NULL)?(?: DEFAULT (.+))?$/.exec(
          line,
        );
      if (!column) throw new Error(`Unparsed SQL column line: ${line}`);
      columns.set(column[1] as string, {
        type: column[2] as string,
        notNull: column[3] === ' NOT NULL' || column[2] === 'BIGSERIAL',
        default: column[5] ?? null,
      });
    }

    tables.set(table, columns);
    uniques.set(table, tableUniques);
  }

  for (const match of source.matchAll(/CREATE INDEX "(\w+)" ON "(\w+)"\(([^)]*)\);/g)) {
    const table = match[2] as string;
    const list = indexes.get(table) ?? [];
    list.push(splitColumns(match[3] as string));
    indexes.set(table, list);
  }

  for (const match of source.matchAll(
    /ALTER TABLE "(\w+)" ADD CONSTRAINT "\w+" FOREIGN KEY \(([^)]*)\) REFERENCES "(\w+)"\(([^)]*)\)([^;]*);/g,
  )) {
    const table = match[1] as string;
    const onDelete = /ON DELETE (CASCADE|RESTRICT|SET NULL|NO ACTION|SET DEFAULT)/.exec(
      match[5] ?? '',
    );
    const list = foreignKeys.get(table) ?? [];
    list.push({
      columns: splitColumns(match[2] as string),
      table: match[3] as string,
      refColumns: splitColumns(match[4] as string),
      onDelete: onDelete?.[1] ?? null,
    });
    foreignKeys.set(table, list);
  }

  return { enums, tables, primaryKeys, uniques, indexes, foreignKeys };
}

function splitColumns(raw: string): string[] {
  return raw
    .split(',')
    .map((column) => column.trim().replace(/^"|"$/g, ''))
    .filter(Boolean);
}

// ───────────────────────────── comparison ─────────────────────────────

const PRISMA_ON_DELETE: Record<string, string> = {
  Cascade: 'CASCADE',
  Restrict: 'RESTRICT',
  SetNull: 'SET NULL',
  NoAction: 'NO ACTION',
  SetDefault: 'SET DEFAULT',
};

describe('prisma schema ↔ migration SQL drift', () => {
  const schema = parseSchema(readFileSync(SCHEMA_PATH, 'utf8'));
  const sql = parseSql(readFileSync(MIGRATION_PATH, 'utf8'));

  it('DRIFT-01 declares the same enums with the same values', () => {
    const problems: string[] = [];
    for (const [name, values] of schema.enums) {
      const migrated = sql.enums.get(name);
      if (!migrated) {
        problems.push(`enum ${name} exists in schema.prisma but not in the migration`);
        continue;
      }
      if (migrated.join(',') !== values.join(',')) {
        problems.push(`enum ${name}: migration [${migrated}] vs schema [${values}]`);
      }
    }
    for (const name of sql.enums.keys()) {
      if (!schema.enums.has(name))
        problems.push(`enum ${name} exists in the migration but not in the schema`);
    }
    expect(problems).toEqual([]);
  });

  it('DRIFT-02 creates one table per model, with matching columns and types', () => {
    const problems: string[] = [];

    for (const model of schema.models.values()) {
      const columns = sql.tables.get(model.table);
      if (!columns) {
        problems.push(`table ${model.table} (model ${model.name}) is missing from the migration`);
        continue;
      }

      const expected = new Set<string>();
      for (const field of model.fields) {
        if (isRelation(field, schema.models)) continue;
        expected.add(field.column);

        const column = columns.get(field.column);
        if (!column) {
          problems.push(`${model.table}.${field.column} (${field.type}) is missing`);
          continue;
        }
        const expectedType = sqlTypeOf(field, schema.enums);
        if (column.type !== expectedType) {
          problems.push(
            `${model.table}.${field.column}: type ${column.type} vs expected ${expectedType}`,
          );
        }
        if (column.notNull !== !field.optional) {
          problems.push(
            `${model.table}.${field.column}: ${column.notNull ? 'NOT NULL' : 'nullable'} vs schema ${
              field.optional ? 'nullable' : 'NOT NULL'
            }`,
          );
        }
      }

      for (const column of columns.keys()) {
        if (!expected.has(column))
          problems.push(`${model.table}.${column} exists in SQL but not in the schema`);
      }
    }

    for (const table of sql.tables.keys()) {
      if (![...schema.models.values()].some((model) => model.table === table)) {
        problems.push(`table ${table} exists in the migration but not in the schema`);
      }
    }

    expect(problems).toEqual([]);
  });

  it('DRIFT-03 declares the same primary keys, uniques and indexes', () => {
    const problems: string[] = [];

    for (const model of schema.models.values()) {
      const columnsOf = (names: string[]): string[] =>
        names.map((name) => {
          const field = model.fields.find((candidate) => candidate.name === name);
          if (!field) throw new Error(`${model.name}: unknown field ${name} in a block attribute`);
          return field.column;
        });

      const singleId = model.fields
        .filter((field) => /@id\b/.test(field.attributes))
        .map((field) => field.column);
      const compositeId = model.blocks.find((block) => block.startsWith('@@id('));
      const expectedPk = compositeId
        ? columnsOf(splitColumns(/\[([^\]]+)\]/.exec(compositeId)?.[1] as string))
        : singleId;
      const actualPk = sql.primaryKeys.get(model.table) ?? [];
      if (expectedPk.join(',') !== actualPk.join(',')) {
        problems.push(`${model.table}: primary key [${actualPk}] vs expected [${expectedPk}]`);
      }

      const expectedUniques: string[] = [];
      for (const block of model.blocks.filter((candidate) => candidate.startsWith('@@unique('))) {
        expectedUniques.push(
          columnsOf(splitColumns(/\[([^\]]+)\]/.exec(block)?.[1] as string)).join(','),
        );
      }
      for (const field of model.fields) {
        if (/@unique\b/.test(field.attributes)) expectedUniques.push(field.column);
      }
      const actualUniques = (sql.uniques.get(model.table) ?? []).map((columns) =>
        columns.join(','),
      );
      for (const unique of expectedUniques) {
        if (!actualUniques.includes(unique))
          problems.push(`${model.table}: missing UNIQUE (${unique})`);
      }

      const expectedIndexes: string[] = model.blocks
        .filter((block) => block.startsWith('@@index('))
        .map((block) =>
          columnsOf(splitColumns(/\[([^\]]+)\]/.exec(block)?.[1] as string)).join(','),
        );
      const actualIndexes = (sql.indexes.get(model.table) ?? []).map((columns) =>
        columns.join(','),
      );
      for (const index of expectedIndexes) {
        if (!actualIndexes.includes(index))
          problems.push(`${model.table}: missing INDEX (${index})`);
      }
    }

    expect(problems).toEqual([]);
  });

  it('DRIFT-04 declares the same foreign keys with the same delete behaviour', () => {
    const problems: string[] = [];

    for (const model of schema.models.values()) {
      const expected = new Map<
        string,
        { table: string; refColumns: string[]; onDelete: string | null }
      >();

      for (const field of model.fields) {
        if (!isRelation(field, schema.models)) continue;
        const fieldsMatch = /fields:\s*\[([^\]]+)\]/.exec(field.attributes);
        const refMatch = /references:\s*\[([^\]]+)\]/.exec(field.attributes);
        if (!fieldsMatch || !refMatch) continue;

        const target = schema.models.get(field.type.replace(/\[\]$/, '')) as SchemaModel;
        const columns = splitColumns(fieldsMatch[1] as string).map(
          (name) => model.fields.find((candidate) => candidate.name === name)?.column as string,
        );
        const refColumns = splitColumns(refMatch[1] as string).map(
          (name) => target.fields.find((candidate) => candidate.name === name)?.column as string,
        );
        const onDelete = /onDelete:\s*(\w+)/.exec(field.attributes)?.[1];

        expected.set(columns.join(','), {
          table: target.table,
          refColumns,
          onDelete: onDelete ? (PRISMA_ON_DELETE[onDelete] as string) : null,
        });
      }

      const actual = sql.foreignKeys.get(model.table) ?? [];
      for (const [key, want] of expected) {
        const found = actual.find((candidate) => candidate.columns.join(',') === key);
        if (!found) {
          problems.push(`${model.table}: missing foreign key (${key})`);
          continue;
        }
        if (found.table !== want.table) {
          problems.push(
            `${model.table}(${key}) references ${found.table} vs expected ${want.table}`,
          );
        }
        if (found.refColumns.join(',') !== want.refColumns.join(',')) {
          problems.push(
            `${model.table}(${key}) references columns [${found.refColumns}] vs expected [${want.refColumns}]`,
          );
        }
        if ((found.onDelete ?? null) !== want.onDelete) {
          problems.push(
            `${model.table}(${key}) ON DELETE ${found.onDelete} vs expected ${want.onDelete}`,
          );
        }
      }

      for (const fk of actual) {
        if (!expected.has(fk.columns.join(','))) {
          problems.push(
            `${model.table}: foreign key (${fk.columns}) is not declared in the schema`,
          );
        }
      }
    }

    expect(problems).toEqual([]);
  });
});
