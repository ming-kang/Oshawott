import { Workspace } from "../contracts/workspace.ts";
import type { Principal } from "../contracts/hosts.ts";
import type { FacetHost } from "../lib/chord.ts";
import { problem } from "../lib/problems.ts";
import { type EngineServices, requirePanel } from "./facet-services.ts";
import { UserFiles } from "./workspace/user-files.ts";
import { WorkspaceFull } from "./workspace/workspace.ts";

export const orFullProblem = <T>(work: Promise<T>): Promise<T> => work.catch((error) => {
	throw error instanceof WorkspaceFull ? problem("problem.quota") : error;
});

export function serveWorkspace(host: FacetHost<Principal>, { workspace }: EngineServices) {
	const files = new UserFiles(workspace);
	host.serve(Workspace, (_params, principal, self) => {
		requirePanel(principal);
		return {
			usage: self.follow((observer) => workspace.usage.observe(observer)),
			list: ({ path }) => files.list(path),
			search: ({ query, limit }) => files.search(query, limit),
			open: ({ path }) => files.open(path),
			files: ({ paths }) => files.files(paths),
			taken: ({ paths }) => files.taken(paths),
			add: ({ path, parts, replace }) => orFullProblem(files.add(path, parts, replace)),
			createFolder: ({ path }) => files.createFolder(path),
			rename: ({ path, name }) => files.rename(path, name),
			move: ({ paths, to }) => files.move(paths, to),
			copy: ({ paths, to }) => orFullProblem(files.copy(paths, to)),
			remove: ({ paths }) => files.remove(paths),
			trash: () => files.trash(),
			restore: ({ ids }) => files.restore(ids),
			purge: async ({ ids }) => {
				await files.purge(ids);
				return null;
			},
		};
	});
}
