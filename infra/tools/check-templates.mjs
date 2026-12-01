#!/usr/bin/env node
// Offline sanity check for the CloudFormation templates. It cannot replace
// AWS (only a real deployment proves a template), but it catches what breaks
// most first runs: a YAML slip, a Ref to something that does not exist, an
// export one stack publishes under a name another stack does not import.
//
//   node infra/tools/check-templates.mjs            (from the repo root)
//
// Uses js-yaml from the root node_modules (already there through Expo).

import { readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..");
const yaml = createRequire(join(repoRoot, "package.json"))("js-yaml");

// Short-form intrinsic functions, each allowed on a scalar, a list or a map.
const TAGS = ["Ref", "GetAtt", "Sub", "Join", "Select", "Split", "If", "Equals", "Not", "And", "Or",
  "ImportValue", "GetAZs", "Cidr", "FindInMap", "Base64", "Condition"];
const types = TAGS.flatMap((tag) =>
  ["scalar", "sequence", "mapping"].map((kind) => new yaml.Type(`!${tag}`, {
    kind,
    construct: (data) => {
      if (tag === "Ref" || tag === "Condition") return { [tag]: data };
      if (tag === "GetAtt" && typeof data === "string") {
        const dot = data.indexOf(".");
        return { "Fn::GetAtt": [data.slice(0, dot), data.slice(dot + 1)] };
      }
      return { [`Fn::${tag}`]: data };
    },
  })));
const schema = yaml.DEFAULT_SCHEMA.extend(types);

const PSEUDO = new Set(["AWS::AccountId", "AWS::Region", "AWS::Partition", "AWS::StackName", "AWS::StackId",
  "AWS::URLSuffix", "AWS::NoValue", "AWS::NotificationARNs"]);

// Attributes each resource type really returns, for the types used here.
const ATTRS = {
  "AWS::ECR::Repository": ["Arn", "RepositoryUri"],
  "AWS::Logs::LogGroup": ["Arn"],
  "AWS::IAM::Role": ["Arn", "RoleId"],
  "AWS::ECS::Cluster": ["Arn"],
  "AWS::ECS::Service": ["Name", "ServiceArn"],
  "AWS::RDS::DBInstance": ["Endpoint.Address", "Endpoint.Port", "MasterUserSecret.SecretArn", "DBInstanceArn"],
  "AWS::ElasticLoadBalancingV2::LoadBalancer": ["DNSName", "LoadBalancerFullName", "LoadBalancerArn", "CanonicalHostedZoneID"],
  "AWS::ElasticLoadBalancingV2::TargetGroup": ["TargetGroupFullName", "TargetGroupArn", "TargetGroupName"],
  "AWS::SNS::Topic": ["TopicArn", "TopicName"],
  "AWS::EC2::SecurityGroup": ["GroupId", "VpcId"],
};

// An optional argument points the check at another folder (used to test the checker itself).
const dir = process.argv[2] ? resolve(process.argv[2]) : join(repoRoot, "infra", "cfn");
const files = readdirSync(dir).filter((f) => f.endsWith(".yaml")).sort();
const problems = [];
const notes = [];
const exportsByName = new Map(); // export name -> file
const importsByFile = new Map(); // file -> [export name]
const projectDefaults = new Map();

for (const file of files) {
  const path = join(dir, file);
  const fail = (msg) => problems.push(`${file}: ${msg}`);
  let doc;
  try {
    doc = yaml.load(readFileSync(path, "utf8"), { schema, filename: file });
  } catch (err) {
    fail(`does not parse: ${err.message}`);
    continue;
  }
  const size = statSync(path).size;
  // "aws cloudformation deploy" needs an S3 bucket above this size.
  if (size > 51200) fail(`is ${size} bytes; the direct-upload limit is 51200`);

  const params = doc.Parameters ?? {};
  const resources = doc.Resources ?? {};
  const conditions = doc.Conditions ?? {};
  const outputs = doc.Outputs ?? {};
  const usedParams = new Set();
  projectDefaults.set(file, params.ProjectName?.Default);

  // A condition defined as "A and B" guarantees A and guarantees B. Something
  // that exists only under it may therefore use what exists under A.
  const implied = (name, seen = new Set()) => {
    if (!name || seen.has(name)) return seen;
    seen.add(name);
    const members = conditions[name]?.["Fn::And"];
    if (Array.isArray(members)) for (const m of members) if (m && typeof m.Condition === "string") implied(m.Condition, seen);
    return seen;
  };

  for (const [id, res] of Object.entries(resources)) {
    if (!res || typeof res.Type !== "string") fail(`resource ${id} has no Type`);
    if (res.Condition && !(res.Condition in conditions)) fail(`resource ${id} uses unknown condition ${res.Condition}`);
    for (const dep of [res.DependsOn ?? []].flat()) {
      if (!(dep in resources)) fail(`resource ${id} DependsOn unknown resource ${dep}`);
      // A dependency on a resource that may not exist is easy to get wrong:
      // it is only safe when the dependent exists in no case where the other does not.
      else if (resources[dep].Condition && !implied(res.Condition).has(resources[dep].Condition)) {
        fail(`resource ${id} DependsOn ${dep}, which may not exist when ${id} does`);
      }
    }
  }

  const known = (name) => name in params || name in resources || PSEUDO.has(name);
  const defaultOf = (name) => (name in params ? params[name].Default : undefined);

  // Resolve a string-valued expression with parameter defaults, for export names.
  const resolveText = (node) => {
    if (typeof node === "string") return node;
    if (node && typeof node === "object" && "Ref" in node) return String(defaultOf(node.Ref) ?? `<${node.Ref}>`);
    if (node && typeof node === "object" && "Fn::Sub" in node) {
      const [text, locals] = Array.isArray(node["Fn::Sub"]) ? node["Fn::Sub"] : [node["Fn::Sub"], {}];
      return text.replace(/\$\{([^!}][^}]*)\}/g, (_, v) =>
        v in locals ? resolveText(locals[v]) : String(defaultOf(v) ?? `<${v}>`));
    }
    return "<unresolved>";
  };

  // `guards` is the set of conditions known to be true at this point of the tree.
  const checkTarget = (name, where, guards) => {
    if (!known(name)) return fail(`${where} points at ${name}, which is not a parameter, resource or pseudo parameter`);
    if (name in params) usedParams.add(name);
    const cond = resources[name]?.Condition;
    if (cond && !guards.has(cond)) fail(`${where} uses conditional resource ${name} outside an If on ${cond}`);
  };

  const walk = (node, where, guards) => {
    if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${where}[${i}]`, guards));
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      const at = `${where}.${key}`;
      if (key === "Ref") {
        checkTarget(value, at, guards);
      } else if (key === "Fn::GetAtt") {
        const [id, attr] = Array.isArray(value) ? [value[0], value.slice(1).join(".")] : String(value).split(/\.(.*)/s);
        if (!(id in resources)) fail(`${at} points at unknown resource ${id}`);
        else {
          checkTarget(id, at, guards);
          const valid = ATTRS[resources[id].Type];
          if (!valid) notes.push(`${file}: ${at}: attribute ${attr} of ${resources[id].Type} not checked (type not in the table)`);
          else if (!valid.includes(attr)) fail(`${at}: ${resources[id].Type} has no attribute ${attr}`);
        }
      } else if (key === "Fn::Sub") {
        const [text, locals] = Array.isArray(value) ? value : [value, {}];
        for (const m of String(text).matchAll(/\$\{([^!}][^}]*)\}/g)) {
          const name = m[1].trim();
          if (name in locals) continue;
          const id = name.includes(".") && !name.startsWith("AWS::") ? name.slice(0, name.indexOf(".")) : name;
          checkTarget(id, `${at} \${${name}}`, guards);
          if (id !== name) {
            const valid = ATTRS[resources[id]?.Type];
            const attr = name.slice(id.length + 1);
            if (valid && !valid.includes(attr)) fail(`${at}: ${resources[id].Type} has no attribute ${attr}`);
          }
        }
        walk(locals, at, guards);
      } else if (key === "Fn::If") {
        const [cond, yes, no] = value;
        if (!(cond in conditions)) fail(`${at} uses unknown condition ${cond}`);
        walk(yes, `${at}[then]`, new Set([...guards, ...implied(cond)]));
        walk(no, `${at}[else]`, guards);
      } else if (key === "Condition" && typeof value === "string" && where.startsWith("Conditions")) {
        if (!(value in conditions)) fail(`${at} uses unknown condition ${value}`);
      } else if (key === "Fn::ImportValue") {
        const name = resolveText(value);
        importsByFile.set(file, [...(importsByFile.get(file) ?? []), name]);
        walk(value, at, guards);
      } else {
        walk(value, at, guards);
      }
    }
  };

  walk(conditions, "Conditions", new Set());
  for (const [id, res] of Object.entries(resources)) {
    walk(res, `Resources.${id}`, implied(res.Condition));
  }
  for (const [id, out] of Object.entries(outputs)) {
    if (out.Condition && !(out.Condition in conditions)) fail(`output ${id} uses unknown condition ${out.Condition}`);
    walk(out, `Outputs.${id}`, implied(out.Condition));
    if (out.Export) {
      const name = resolveText(out.Export.Name);
      if (exportsByName.has(name)) fail(`export ${name} is already published by ${exportsByName.get(name)}`);
      exportsByName.set(name, file);
    }
  }
  for (const name of Object.keys(params)) {
    if (!usedParams.has(name)) fail(`parameter ${name} is never used`);
  }
  console.log(`ok  ${file}: ${Object.keys(params).length} parameters, ${Object.keys(resources).length} resources, ${Object.keys(outputs).length} outputs, ${size} bytes`);
}

// Cross-stack names. A stack may only import from a stack deployed before it,
// and the files are named in deployment order.
const usedExports = new Set();
for (const [file, names] of importsByFile) {
  for (const name of new Set(names)) {
    const source = exportsByName.get(name);
    if (!source) problems.push(`${file}: imports ${name}, which no template exports`);
    else if (source >= file) problems.push(`${file}: imports ${name} from ${source}, which is deployed later`);
    else usedExports.add(name);
  }
}
for (const [name, file] of exportsByName) {
  if (!usedExports.has(name)) notes.push(`${file}: export ${name} is not imported by any template (read by the scripts, or spare)`);
}
if (new Set(projectDefaults.values()).size > 1) {
  problems.push(`ProjectName defaults differ between templates: ${JSON.stringify([...projectDefaults])}`);
}
console.log(`ok  cross-stack: ${exportsByName.size} exports, ${usedExports.size} of them imported, ${[...importsByFile.values()].flat().length} import sites`);

for (const n of notes) console.log(`note  ${n}`);
if (problems.length) {
  for (const p of problems) console.error(`FAIL  ${p}`);
  process.exit(1);
}
console.log("all template checks passed");
