import type { SaveEdits } from "../core/index.ts";
import { managedTable } from "../core/node.ts";
import { propose, validate } from "./edits.ts";
import { checkRoots, checkVersions, conflict, failure, snapshot } from "./files.ts";
import { commit } from "./transaction.ts";

export const saveEdits: SaveEdits = async (config, before, edits) => {
  const destination = managedTable(new Date());
  try {
    await checkRoots(config);
    await validate(config, edits);
    await checkVersions(config.dataRoot, before.files);
    const current = await snapshot(config, "conflict");
    for (const [file, { version }] of Object.entries(current.files)) {
      if (before.files[file]?.version !== version) conflict(file);
    }
    if (Object.keys(current.files).length !== Object.keys(before.files).length) conflict(".");
    const proposal = propose(current, edits, destination);
    const after = proposal.files.size ? await commit(config, current, proposal) : current;
    const versions = Object.fromEntries(Object.entries(after.files).map(([key, f]) => [key, f.version]));
    return { ok: true, versions };
  } catch (error) {
    const { kind, diagnostics } = failure(error, ".");
    return { ok: false, kind, diagnostics };
  }
};
