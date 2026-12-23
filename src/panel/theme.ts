export type Theme = "system" | "light" | "dark";

const THEME_KEY = "oshawott:theme";

export function savedTheme(): Theme {
	const value = localStorage.getItem(THEME_KEY);
	return value === "light" || value === "dark" ? value : "system";
}

export function applyTheme(theme: Theme) {
	document.documentElement.dataset.theme = theme;
	if (theme === "system") localStorage.removeItem(THEME_KEY);
	else localStorage.setItem(THEME_KEY, theme);
}

export function darkTheme(): boolean {
	const { theme } = document.documentElement.dataset;
	return theme === "dark" || (theme !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
}
