import { parseArgs } from "node:util";

import { createDb } from "../db/client";
import { EnvError, loadEnv } from "../env";
import { createFlagStore } from "../lib/flags";
import { systemClock } from "../lib/time";
import { createClaude } from "./claude";
import { createAiService, type AiLog } from "./service";
import { scrubComment } from "./scrub";

/**
 * The AI layer by hand, for local runs and support (`npm run ai:refresh -- …`). Reads `api/.env`
 * like the API. Every model call it makes is counted in `ai_usage` and logged with its tokens and
 * cost, never its content. It honours the flags and the monthly budget, as the API does.
 *
 *   --member <uuid>            refresh one member's AI profile now, with one direct call
 *   --batch [--member <uuid>]  submit a manual batch (Message Batches API): every member with something new, or the ones named
 *   --nightly                  what the nightly job does: submit tonight's batch if it has not run
 *   --collect [--wait]         collect ended batches; with --wait, poll every 30 s until none is pending
 *   --queue                    analyse the comments waiting in the queue
 *   --sentiment --rating <1-5> --comment "<text>"
 *                              analyse one made-up comment and print the result (nothing stored but its usage row)
 */

const log: AiLog = {
  info: (object, message) => console.log(JSON.stringify({ level: "info", msg: message, ...object })),
  warn: (object, message) => console.warn(JSON.stringify({ level: "warn", msg: message, ...object })),
  error: (object, message) => console.error(JSON.stringify({ level: "error", msg: message, ...object })),
};

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      member: { type: "string", multiple: true },
      batch: { type: "boolean" },
      nightly: { type: "boolean" },
      collect: { type: "boolean" },
      wait: { type: "boolean" },
      queue: { type: "boolean" },
      sentiment: { type: "boolean" },
      rating: { type: "string" },
      comment: { type: "string" },
      force: { type: "boolean" },
    },
  });

  let env;
  try {
    env = loadEnv();
  } catch (error) {
    console.error(error instanceof EnvError ? error.message : error);
    process.exit(1);
  }
  if (!env.anthropicApiKey) {
    console.error("ANTHROPIC_API_KEY is not set: the AI layer is off (the API answers with the rules).");
    process.exit(1);
  }
  const handle = createDb(env);
  const ai = createAiService({
    db: handle.db,
    flags: createFlagStore(handle.db),
    claude: createClaude(env.anthropicApiKey),
    budgetUsd: env.aiMonthlyBudgetUsd,
    jobs: false,
    clock: systemClock,
    log,
  });

  try {
    if (values.sentiment) {
      const rating = values.rating === undefined ? null : Number(values.rating);
      const comment = values.comment ?? "";
      if (!comment) throw new Error("--sentiment needs --comment");
      console.log(JSON.stringify({ scrubbed: scrubComment(comment).text }));
      const result = await ai.analyseComment({ rating, subject: "order", comment });
      console.log(JSON.stringify(result, null, 2));
    } else if (values.batch) {
      console.log(JSON.stringify(await ai.submitBatch("manual", { ...(values.member ? { memberIds: values.member } : {}), force: values.force === true })));
    } else if (values.nightly) {
      console.log(JSON.stringify(await ai.submitBatch("nightly")));
    } else if (values.collect) {
      for (;;) {
        const result = await ai.collectBatches();
        console.log(JSON.stringify(result));
        if (!values.wait || result.pending === 0) break;
        await new Promise((resolve) => setTimeout(resolve, 30_000));
      }
    } else if (values.queue) {
      console.log(JSON.stringify({ handled: await ai.drainFeedback() }));
    } else if (values.member?.length) {
      for (const memberId of values.member) {
        const result = await ai.refreshMember(memberId, { force: true });
        console.log(JSON.stringify({ memberId, outcome: result.outcome, picks: result.profile?.picks ?? null, summary: result.profile?.summary ?? null, segments: result.profile?.segments ?? null }, null, 2));
      }
    } else {
      console.error("Nothing to do. See the comment at the top of src/ai/cli.ts.");
      process.exitCode = 1;
    }
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? `${error.name}: ${error.message}` : error);
  process.exit(1);
});
