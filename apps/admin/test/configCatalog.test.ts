import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import { Layout } from "../src/components/Layout.js";
import { ConfigPage } from "../src/pages/ConfigPage.js";

const routerState = vi.hoisted(() => ({ path: "/" }));

vi.mock("react-router-dom", async (importOriginal) => {
  const router = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...router,
    BrowserRouter: ({ children }: { children: React.ReactNode }) =>
      createElement(router.MemoryRouter, { initialEntries: [routerState.path] }, children),
    Navigate: ({ to }: { to: string }) => createElement("div", null, `redirect:${to}`),
  };
});

vi.mock("../src/auth/AuthContext.js", () => ({
  AuthProvider: ({ children }: { children: React.ReactNode }) =>
    createElement(Fragment, null, children),
  useAuth: () => ({
    user: { username: "tester", role: "OWNER" },
    loading: false,
    login: vi.fn(),
    logout: vi.fn(),
  }),
}));

vi.mock("../src/pages/CatalogPage.js", () => ({
  CatalogPage: () => createElement("div", null, "catalog-page"),
}));

function renderApp(path: string): string {
  routerState.path = path;
  return renderToStaticMarkup(createElement(App));
}

describe("Catalog in Config", () => {
  it("renders the existing CatalogPage in the selected Catálogo tab", () => {
    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        { initialEntries: ["/config?tab=catalog"] },
        createElement(ConfigPage),
      ),
    );

    expect(html).toMatch(/<a[^>]*aria-current="page"[^>]*>Catálogo<\/a>/);
    expect(html).toContain('href="/config?tab=catalog"');
    expect(html).toContain("catalog-page");
  });

  it("does not expose a standalone Catálogo sidebar link", () => {
    const html = renderToStaticMarkup(
      createElement(MemoryRouter, { initialEntries: ["/config"] }, createElement(Layout)),
    );

    expect(html).toContain("Configuración técnica");
    expect(html).not.toContain('href="/catalog"');
    expect(html).not.toContain(">Catálogo</a>");
  });

  it("does not expose the standalone /catalog route", () => {
    const html = renderApp("/catalog");

    expect(html).not.toContain("catalog-page");
    expect(html).toContain("redirect:/");
  });

  it("keeps the branches and staff redirects into Config tabs", () => {
    expect(renderApp("/branches")).toContain("redirect:/config?tab=branches");
    expect(renderApp("/staff")).toContain("redirect:/config?tab=staff");
  });
});
