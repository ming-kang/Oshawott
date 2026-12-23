export const WORKSPACE = "/workspace";

export function resolvePath(cwd: string, path: string): string {
	const parts: string[] = [];
	for (const part of (path.startsWith("/") ? path : `${cwd}/${path}`).split("/")) {
		if (part === "" || part === ".") continue;
		if (part === "..") parts.pop();
		else parts.push(part);
	}
	return `/${parts.join("/")}`;
}

export const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const prefixOf = (directory: string) => (directory === "/" ? "/" : `${directory}/`);
export const isWithin = (directory: string, path: string) => path === directory || path.startsWith(prefixOf(directory));

const MAX_NAME_LENGTH = 255;

export const isFileName = (name: string) =>
	name.trim() !== "" && name !== "." && name !== ".." && name.length <= MAX_NAME_LENGTH && !/[\\/:\u0000-\u001f\u007f]/.test(name);

export function numberedName(name: string, kind: "file" | "directory", number: number): string {
	const dot = kind === "file" ? name.lastIndexOf(".") : -1;
	const at = dot > 0 ? dot : name.length;
	const end = ` (${number})${name.slice(at)}`;
	return name.slice(0, Math.min(at, Math.max(1, MAX_NAME_LENGTH - end.length))) + end;
}
