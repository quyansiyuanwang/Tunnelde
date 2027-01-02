import "@/i18n/i18n";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ServerOverview } from "@/features/hosts/overview/ServerOverview";
import { executeHostPanelCommand } from "@/features/hosts/panel/execute";
import { api } from "@/lib/api/ipc";
import { useHosts } from "@/store/hosts/hosts";
import { useSsh } from "@/store/session/ssh";
import { useWorkspace, workspaceRecords } from "@/store/workspace";
import { host, session } from "./fixtures";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/diagnosticInvoke", () => ({ diagnosticInvoke: invoke }));

const initialHosts = useHosts.getState();
const initialSsh = useSsh.getState();
const initialWorkspace = useWorkspace.getState();
const id = "sidebar:serverOverview";
const overview = () => useWorkspace.getState().tabs.find((tab) => tab.id === id);
const checkbox = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const enter = () => executeHostPanelCommand({ operation: "serverOverview" });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const footer = () => within(screen.getByRole("dialog").querySelector("footer")!);

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", undefined);
  useHosts.setState({ hosts: [host("a"), host("b")] });
  vi.spyOn(api, "remoteStats").mockImplementation(() => new Promise(() => {}));
  vi.spyOn(api, "markHostUsed").mockResolvedValue(undefined);
  vi.spyOn(api, "sshDisconnect").mockResolvedValue(undefined);
  invoke.mockImplementation(async (command, args) => {
    if (command === "connection_review_prepare")
      return { review: { hostId: args.displayed.id, revision: "review" }, jumpHosts: [] };
    if (command === "connection_review_connect")
      return { ...session(args.request.hostId), terminal: !args.request.background };
    throw new Error(command);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  useHosts.setState(initialHosts);
  useSsh.setState(initialSsh);
  useWorkspace.setState(initialWorkspace);
});

it("restores a browsing overview, replaces it on navigation and respects explicit pins", async () => {
  const workspace = useWorkspace.getState();
  workspace.openSidebar("hosts");
  await enter();
  expect(overview()).toMatchObject({ preview: true, pinned: false });
  expect(useWorkspace.getState().tabs.find((tab) => tab.id === "sidebar:hosts")?.preview).toBe(
    false,
  );
  workspace.hydrate(workspaceRecords());
  expect(overview()?.preview).toBe(true);
  workspace.openPage("settings");
  expect(overview()).toBeUndefined();
  await enter();
  expect(useWorkspace.getState().tabs.filter((tab) => tab.preview)).toEqual([overview()]);
  workspace.togglePin(id);
  workspace.openPage("settings");
  await enter();
  expect(overview()).toMatchObject({ preview: false, pinned: true });
  expect(useWorkspace.getState().activeId).toBe(id);
});

it("toggles the whole card once, ignores busy cards and keeps checkbox activation separate from monitoring", async () => {
  const openMonitor = vi.fn();
  useWorkspace.setState({ openMonitor });
  useSsh.setState({
    sessions: [
      { ...session("a", "proxy"), purpose: "proxy", terminal: false },
      { ...session("a"), terminal: false },
    ],
    connectingHostIds: ["b"],
  });
  render(<ServerOverview />);
  const input = checkbox("Server a");
  const card = input.closest("label")!;
  fireEvent.click(within(card).getByText("CPU"));
  expect(input.checked).toBe(true);
  fireEvent.click(within(card).getByText(/Load/));
  expect(input.checked).toBe(false);
  fireEvent.click(card);
  expect(input.checked).toBe(true);
  fireEvent.click(input);
  expect(input.checked).toBe(false);
  fireEvent.doubleClick(input);
  const busy = checkbox("Server b");
  fireEvent.click(busy.closest("label")!);
  fireEvent.doubleClick(busy.closest("label")!);
  expect(busy.checked).toBe(false);
  expect(openMonitor).not.toHaveBeenCalled();
  fireEvent.doubleClick(within(card).getByText("CPU"));
  await waitFor(() =>
    expect(openMonitor).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: "a", terminal: false }),
    ),
  );
  expect(input.checked).toBe(false);
});

it.each(["close", "back", "escape", "title"] as const)(
  "dismisses batch results via %s without replacing the overview, scrolling or opening a terminal",
  async (exit) => {
    await enter();
    render(<ServerOverview />);
    const filter = screen.getByRole<HTMLInputElement>("combobox", { name: "Search hosts" });
    const body = filter.closest<HTMLElement>(".server-overview__body")!;
    fireEvent.change(filter, { target: { value: "@tag:lab" } });
    body.scrollTop = 72;
    fireEvent.click(checkbox("Server a"));
    fireEvent.click(button("Connect (1)"));
    const confirm = button("Confirm connect (1)");
    expect(document.activeElement).toBe(confirm);
    expect(screen.getByRole("dialog").textContent).toContain("in the background");
    fireEvent.click(confirm);
    await screen.findByText("Processed 1 / 1 · Failed 0");
    const close = footer().getByRole("button", { name: "Close" });
    expect(document.activeElement).toBe(close);
    if (exit === "escape") fireEvent.keyDown(window, { key: "Escape" });
    else if (exit === "title")
      fireEvent.click(
        within(screen.getByRole("dialog").querySelector("header")!).getByRole("button"),
      );
    else fireEvent.click(exit === "close" ? close : button("Back to overview"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("combobox")).toBe(filter);
    expect(filter.value).toBe("@tag:lab");
    expect(body.scrollTop).toBe(72);
    expect(checkbox("Server a").checked).toBe(false);
    expect(useWorkspace.getState().activeId).toBe(id);
    expect(useWorkspace.getState().tabs.map((tab) => tab.id)).toEqual([id]);
    expect(useSsh.getState().sessions).toEqual([{ ...session("a"), terminal: false }]);
    fireEvent.click(checkbox("Server a"));
    fireEvent.click(button("Disconnect (1)"));
    const disconnect = button("Confirm disconnect (1)");
    expect(document.activeElement).toBe(disconnect);
    await act(async () => fireEvent.click(disconnect));
    expect(api.sshDisconnect).toHaveBeenCalledExactlyOnceWith("a");
    expect(useSsh.getState().sessions).toEqual([]);
    fireEvent.click(footer().getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("combobox")).toBe(filter);
    expect(checkbox("Server a").checked).toBe(false);
    expect(useWorkspace.getState().activeId).toBe(id);
  },
);

it("reopens a closed preview as a preview after browsing another page", async () => {
  await enter();
  const workspace = useWorkspace.getState();
  workspace.close(id);
  workspace.openPage("settings");
  await enter();
  expect(overview()).toMatchObject({ preview: true, pinned: false });
  expect(useWorkspace.getState().tabs.filter((tab) => tab.preview)).toEqual([overview()]);
});

it("keeps layout buttons independent of selection and monitoring", () => {
  const openMonitor = vi.fn();
  useWorkspace.setState({ openMonitor });
  useSsh.setState({ sessions: [session("a")] });
  render(<ServerOverview />);
  fireEvent.click(checkbox("Server a"));
  fireEvent.click(button("Edit layout"));
  fireEvent.click(button("Move Server a later"));
  const resize = button(/Resize Server a/);
  fireEvent.click(resize);
  fireEvent.doubleClick(resize);
  expect(checkbox("Server a").checked).toBe(true);
  expect(checkbox("Server b").checked).toBe(false);
  expect(openMonitor).not.toHaveBeenCalled();
});

it("rechecks hosts and ordinary sessions after asynchronous preparation", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const connect = vi.fn();
  invoke.mockImplementation(async (command, args) => {
    if (command === "connection_review_prepare") {
      await pending;
      return { review: { hostId: args.displayed.id, revision: "review" }, jumpHosts: [] };
    }
    connect();
    return { ...session(args.request.hostId, "duplicate"), terminal: false };
  });
  render(<ServerOverview />);
  fireEvent.click(button("Select visible"));
  fireEvent.click(button("Connect (2)"));
  fireEvent.click(button("Confirm connect (2)"));
  await waitFor(() => expect(useSsh.getState().connectingHostIds).toHaveLength(2));
  await act(async () => {
    useHosts.setState({ hosts: [{ ...host("a"), host: "changed.invalid" }, host("b")] });
    useSsh.getState().acceptSession(session("b", "already-connected"));
    release();
  });
  expect(connect).not.toHaveBeenCalled();
  expect(screen.getByText("Processed 2 / 2 · Failed 2")).toBeTruthy();
  expect(screen.getByText(/The host, jump route/)).toBeTruthy();
  expect(screen.getByText("The session is busy")).toBeTruthy();
  expect(useSsh.getState().connectingHostIds).toEqual([]);
  expect(useSsh.getState().sessions).toEqual([session("b", "already-connected")]);
  fireEvent.click(footer().getByRole("button", { name: "Close" }));
  expect(checkbox("Server a").checked).toBe(false);
  expect(checkbox("Server b").checked).toBe(true);
});

it("stops queued work on teardown and leaves admitted sessions in the SSH store", async () => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  useHosts.setState({ hosts: ["a", "b", "c", "d", "e"].map(host) });
  invoke.mockImplementation(async (command, args) => {
    if (command === "connection_review_prepare")
      return { review: { hostId: args.displayed.id, revision: "review" }, jumpHosts: [] };
    await pending;
    return { ...session(args.request.hostId), terminal: !args.request.background };
  });
  const view = render(<ServerOverview />);
  fireEvent.click(button("Select visible"));
  fireEvent.click(button("Connect (5)"));
  fireEvent.click(button("Confirm connect (5)"));
  await waitFor(() => expect(useSsh.getState().connectingHostIds).toHaveLength(4));
  view.unmount();
  release();
  await waitFor(() => expect(useSsh.getState().connectingHostIds).toEqual([]));
  expect(
    useSsh
      .getState()
      .sessions.map((s) => s.hostId)
      .sort(),
  ).toEqual(["a", "b", "c", "d"]);
  expect(api.sshDisconnect).not.toHaveBeenCalled();
});
