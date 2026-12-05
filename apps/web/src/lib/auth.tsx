import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { appMode, isSupabaseConfigured, supabase } from "./supabase";
import {
  googleOAuthRedirectTo,
  isNativeApp,
  registerNativeAuthListener,
  startNativeGoogleOAuth,
} from "./nativeAuth";
import { requestPasswordReset as requestPasswordResetEmail } from "./passwordReset";
import {
  loadDemoMembers,
  loadDemoSession,
  loadDemoWorkspaces,
  newId,
  saveDemoMembers,
  saveDemoSession,
  saveDemoWorkspaces,
  type DemoMember,
  type DemoUser,
  type DemoWorkspace,
} from "./demo";
import {
  createLiveWorkspace,
  MAX_WORKSPACES,
  validateWorkspaceName,
  type WorkspaceDb,
} from "./workspaces";
import {
  deleteLiveWorkspace,
  isDuplicateWorkspaceName,
  isLastWorkspace,
  loadLastWorkspaceId,
  renameLiveWorkspace,
  resolveCurrentWorkspaceId,
  saveLastWorkspaceId,
  type WorkspaceManageDb,
} from "./workspaceManage";

export interface Workspace {
  id: string;
  name: string;
  role: "owner" | "editor" | "approver" | "viewer";
  /** Phase 11 kill switch: true = all scheduled publishing is paused. */
  publishingPaused: boolean;
}

export interface Member {
  id: string;
  email: string;
  role: "owner" | "editor" | "approver" | "viewer";
  status: "active" | "invited";
}

interface AuthState {
  mode: "demo" | "live";
  user: DemoUser | null;
  workspaces: Workspace[];
  currentWorkspace: Workspace | null;
  members: Member[];
  signInDemo: (email: string) => void;
  signUp: (email: string, password: string, displayName: string) => Promise<string | null>;
  signIn: (email: string, password: string) => Promise<string | null>;
  signInWithGoogle: () => Promise<string | null>;
  // Password reset (v0.2.6): emails a Supabase recovery link to
  // <web origin>/reset-password. Returns null when the mail was queued
  // (Supabase answers success even for an unknown email), an error
  // string otherwise. "demo" when Supabase is not configured.
  requestPasswordReset: (email: string) => Promise<string | null>;
  signOut: () => Promise<void>;
  // Creates a workspace. Returns null on success, or an error code the
  // UI must show — in live mode a failed Supabase write is NEVER
  // reported as success with a local-only workspace (that bug made
  // workspaces vanish on reload, 2026-11-30).
  createWorkspace: (name: string, description?: string) => Promise<string | null>;
  switchWorkspace: (id: string) => void;
  // Rename a workspace (owner only in live mode — the RLS policy
  // workspaces_update_owner enforces it; a non-owner gets
  // 'rename-failed'). Returns null on success, or an error code the
  // UI must show ('empty' | 'too-long' | 'duplicate-name' |
  // 'rename-failed').
  renameWorkspace: (id: string, name: string) => Promise<string | null>;
  // Delete a workspace and ALL of its data (every workspace_id FK has
  // ON DELETE CASCADE). Refuses the last remaining workspace
  // ('last-workspace') — the app assumes at least one workspace
  // exists. Returns null on success, or 'last-workspace' |
  // 'delete-failed'. After deleting the current workspace, switches
  // to the first remaining one.
  deleteWorkspace: (id: string) => Promise<string | null>;
  inviteMember: (email: string, role: Member["role"]) => string | null;
  // Phase 11 kill switch: pause / resume ALL scheduled publishing for
  // the current workspace. Returns null on success, or an error code
  // the UI must show. Live mode calls the SECURITY DEFINER function
  // set_workspace_publishing_paused (migration 0016), so owners AND
  // editors can toggle it; demo mode stores it in localStorage.
  setPublishingPaused: (paused: boolean) => Promise<string | null>;
}

const AuthContext = createContext<AuthState | null>(null);

function demoWorkspaceToWorkspace(w: DemoWorkspace): Workspace {
  return {
    id: w.id,
    name: w.name,
    role: w.role,
    publishingPaused: w.publishingPaused ?? false,
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<DemoUser | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [currentWorkspaceId, setCurrentWorkspaceId] = useState<string | null>(null);
  const [members, setMembers] = useState<Member[]>([]);

  // Live mode: load the user's workspaces (via membership) from Supabase.
  // Returns real UUID workspace rows — the app must never use local
  // "ws_..." ids against the database (posts.workspace_id is a UUID FK).
  const loadLiveWorkspaces = useCallback(async (userId: string) => {
    if (!supabase) return;
    const { data, error } = await supabase
      .from("workspace_members")
      .select("role, workspaces(id, name, publishing_paused)")
      .eq("user_id", userId);
    if (error || !data) return;
    const rows = data as unknown as {
      role: string;
      workspaces: { id: string; name: string; publishing_paused?: boolean } | null;
    }[];
    const loaded: Workspace[] = rows
      .filter((r) => r.workspaces !== null)
      .map((r) => ({
        id: (r.workspaces as { id: string; name: string }).id,
        name: (r.workspaces as { id: string; name: string }).name,
        role: r.role as Workspace["role"],
        publishingPaused:
          (r.workspaces as { publishing_paused?: boolean }).publishing_paused ?? false,
      }));
    setWorkspaces(loaded);
    // Restore the last-used workspace when it is still in the list
    // (resolveCurrentWorkspaceId keeps the already-current one first,
    // then the stored id, then the first workspace). Switching never
    // signs the user out — this only sets state + localStorage.
    setCurrentWorkspaceId((prev) =>
      resolveCurrentWorkspaceId(
        prev,
        loaded.map((w) => w.id),
        loadLastWorkspaceId(userId),
      ),
    );
  }, []);

  // Initialise: live Supabase session when configured, demo session otherwise.
  useEffect(() => {
    if (isSupabaseConfigured && supabase) {
      void supabase.auth.getSession().then(({ data }) => {
        const sUser = data.session?.user;
        if (sUser) {
          setUser({
            id: sUser.id,
            email: sUser.email ?? "",
            displayName:
              (sUser.user_metadata?.["display_name"] as string | undefined) ??
              sUser.email ??
              "",
          });
          void loadLiveWorkspaces(sUser.id);
        }
      });
      const { data: listener } = supabase.auth.onAuthStateChange((_e, session) => {
        const sUser = session?.user;
        setUser(
          sUser
            ? {
                id: sUser.id,
                email: sUser.email ?? "",
                displayName:
                  (sUser.user_metadata?.["display_name"] as string | undefined) ??
                  sUser.email ??
                  "",
              }
            : null,
        );
        if (sUser) void loadLiveWorkspaces(sUser.id);
      });
      // Native app only: listen for the OAuth deep link back from the
      // system browser (com.socialhub.app://auth/callback). No-op on web.
      const cleanupNativeAuth = registerNativeAuthListener(supabase);
      return () => {
        listener.subscription.unsubscribe();
        cleanupNativeAuth();
      };
    }
    // Demo mode: restore the local session + workspaces from localStorage.
    const demoUser = loadDemoSession();
    setUser(demoUser);
    const demoWorkspaces = loadDemoWorkspaces().map(demoWorkspaceToWorkspace);
    setWorkspaces(demoWorkspaces);
    const resolvedId = resolveCurrentWorkspaceId(
      null,
      demoWorkspaces.map((w) => w.id),
      loadLastWorkspaceId(demoUser?.id ?? null),
    );
    setCurrentWorkspaceId(resolvedId);
    setMembers(resolvedId ? loadDemoMembers(resolvedId) : []);
    return undefined;
  }, []);

  const currentWorkspace = useMemo(
    () => workspaces.find((w) => w.id === currentWorkspaceId) ?? null,
    [workspaces, currentWorkspaceId],
  );

  // Demo mode: members are stored per workspace — reload them when the
  // current workspace changes, or a switch would keep showing the
  // previous workspace's member list. Live mode keeps its own member
  // state (workspace_members via RLS) and is untouched here. This also
  // fires on mount with the same value the init effect already set.
  useEffect(() => {
    if (appMode !== "demo" || !currentWorkspaceId) return;
    setMembers(loadDemoMembers(currentWorkspaceId));
  }, [appMode, currentWorkspaceId]);

  const signInDemo = useCallback((email: string) => {
    const demoUser: DemoUser = {
      id: newId("demo_user"),
      email,
      displayName: email.split("@")[0] ?? "demo",
    };
    saveDemoSession(demoUser);
    setUser(demoUser);
    const existing = loadDemoWorkspaces();
    if (existing.length === 0) {
      const first: DemoWorkspace = {
        id: newId("ws"),
        name: "আমার প্রথম ওয়ার্কস্পেস",
        role: "owner",
      };
      saveDemoWorkspaces([first]);
      setWorkspaces([demoWorkspaceToWorkspace(first)]);
      setCurrentWorkspaceId(first.id);
      saveLastWorkspaceId(demoUser.id, first.id);
      const owner: DemoMember = {
        id: newId("member"),
        email,
        role: "owner",
        status: "active",
      };
      saveDemoMembers([owner], first.id);
      setMembers([owner]);
    } else {
      const restored = existing.map(demoWorkspaceToWorkspace);
      setWorkspaces(restored);
      const currentId = resolveCurrentWorkspaceId(
        null,
        restored.map((w) => w.id),
        loadLastWorkspaceId(demoUser.id),
      );
      setCurrentWorkspaceId(currentId);
      saveLastWorkspaceId(demoUser.id, currentId);
      setMembers(currentId ? loadDemoMembers(currentId) : []);
    }
  }, []);

  const signUp = useCallback(
    async (email: string, password: string, displayName: string): Promise<string | null> => {
      if (!isSupabaseConfigured || !supabase) return "demo";
      const { error } = await supabase.auth.signUp({
        email,
        password,
        options: { data: { display_name: displayName } },
      });
      return error ? error.message : null;
    },
    [],
  );

  const signIn = useCallback(
    async (email: string, password: string): Promise<string | null> => {
      if (!isSupabaseConfigured || !supabase) return "demo";
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      return error ? error.message : null;
    },
    [],
  );

  const signInWithGoogle = useCallback(async (): Promise<string | null> => {
    if (!isSupabaseConfigured || !supabase) return "demo";
    // Native app: open the authorize URL in a Chrome Custom Tab via
    // startNativeGoogleOAuth. The old path let signInWithOAuth navigate
    // the WebView, which Capacitor handed to the system browser — and the
    // custom-scheme return leg never made it back to the app.
    if (isNativeApp()) return startNativeGoogleOAuth(supabase);
    const { error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: googleOAuthRedirectTo() },
    });
    return error ? error.message : null;
  }, []);

  const requestPasswordReset = useCallback(
    async (email: string): Promise<string | null> => {
      if (!isSupabaseConfigured || !supabase) return "demo";
      return requestPasswordResetEmail(supabase, email);
    },
    [],
  );

  const signOut = useCallback(async () => {
    if (isSupabaseConfigured && supabase) {
      await supabase.auth.signOut();
    }
    saveDemoSession(null);
    setUser(null);
  }, []);

  const createWorkspace = useCallback(
    async (name: string, description?: string): Promise<string | null> => {
      // UI backstop for the 101 limit (the server trigger in migration
      // 0021 is the enforcement that cannot be bypassed) — the TopBar
      // disables the create button at the limit, but a stale render
      // must never create a 102nd workspace from here either.
      if (workspaces.length >= MAX_WORKSPACES) return "limit-reached";
      if (appMode === "demo") {
        const ws: DemoWorkspace = { id: newId("ws"), name, role: "owner" };
        const next = [...loadDemoWorkspaces(), ws];
        saveDemoWorkspaces(next);
        setWorkspaces(next.map(demoWorkspaceToWorkspace));
        setCurrentWorkspaceId(ws.id);
        saveLastWorkspaceId(user?.id ?? null, ws.id);
        return null;
      }
      // Live mode: insert a real workspace row + the creator's owner
      // membership (see lib/workspaces.ts — the id is generated on the
      // client and the insert uses NO .select(), because the SELECT RLS
      // policy hides the row until the membership exists). Any failure
      // is returned as an error — never a local-only workspace.
      if (isSupabaseConfigured && supabase && user) {
        const userId = user.id;
        const userEmail = user.email;
        let res;
        try {
          res = await createLiveWorkspace(supabase as unknown as WorkspaceDb, {
            userId,
            name,
            description,
          });
        } catch {
          // A throw from the client (network, builder misuse) must
          // surface as an error string, never as a rejection — the
          // TopBar create modal only has a `.then()` handler, and a
          // rejection there left the button disabled forever (the
          // 2026-12-05 rename/delete hang; same latent risk here).
          return "workspace-insert-failed";
        }
        if (!res.ok) return res.error;
        // A freshly created workspace is never paused.
        const ws: Workspace = { ...res.workspace, publishingPaused: false };
        setWorkspaces((prev) => [...prev, ws]);
        setCurrentWorkspaceId(ws.id);
        saveLastWorkspaceId(userId, ws.id);
        setMembers((prev) =>
          prev.some((m) => m.email === userEmail && m.role === "owner")
            ? prev
            : [...prev, { id: newId("member"), email: userEmail, role: "owner", status: "active" }],
        );
        return null;
      }
      return "workspace-insert-failed";
    },
    [user, workspaces.length],
  );

  const switchWorkspace = useCallback(
    (id: string) => {
      // Switching only changes which workspace's data the app shows
      // (currentWorkspaceId state) and remembers the choice per user
      // in localStorage. It never signs the user out, never reloads
      // the page, and never touches any other workspace's data.
      setCurrentWorkspaceId(id);
      saveLastWorkspaceId(user?.id ?? null, id);
    },
    [user],
  );

  const renameWorkspace = useCallback(
    async (id: string, name: string): Promise<string | null> => {
      const validated = validateWorkspaceName(name);
      if (!validated.ok) return validated.error;
      const target = workspaces.find((w) => w.id === id);
      if (!target) return "rename-failed";
      if (isDuplicateWorkspaceName(workspaces, validated.name, id)) {
        return "duplicate-name";
      }
      const nextName = validated.name;
      if (appMode === "demo") {
        const next = loadDemoWorkspaces().map((w) =>
          w.id === id ? { ...w, name: nextName } : w,
        );
        saveDemoWorkspaces(next);
        setWorkspaces(next.map(demoWorkspaceToWorkspace));
        return null;
      }
      if (!isSupabaseConfigured || !supabase) return "rename-failed";
      let res;
      try {
        res = await renameLiveWorkspace(
          supabase as unknown as WorkspaceManageDb,
          { id, name: nextName },
        );
      } catch {
        // Never reject: a rejection here left the Rename modal hung
        // with its button disabled forever (live bug 2026-12-05).
        return "rename-failed";
      }
      if (!res.ok) return res.error;
      setWorkspaces((prev) =>
        prev.map((w) => (w.id === id ? { ...w, name: nextName } : w)),
      );
      return null;
    },
    [workspaces],
  );

  const deleteWorkspace = useCallback(
    async (id: string): Promise<string | null> => {
      // Last-workspace guard (see lib/workspaceManage.ts): the app
      // assumes at least one workspace exists, so the final one
      // cannot be deleted. This guard is checked BEFORE any DB call
      // and applies in demo mode too.
      if (isLastWorkspace(workspaces.length)) return "last-workspace";
      if (appMode === "demo") {
        const next = loadDemoWorkspaces().filter((w) => w.id !== id);
        saveDemoWorkspaces(next);
        const mapped = next.map(demoWorkspaceToWorkspace);
        setWorkspaces(mapped);
        const nextId = mapped[0]?.id ?? null;
        setCurrentWorkspaceId(nextId);
        saveLastWorkspaceId(user?.id ?? null, nextId);
        return null;
      }
      if (!isSupabaseConfigured || !supabase) return "delete-failed";
      let res;
      try {
        res = await deleteLiveWorkspace(
          supabase as unknown as WorkspaceManageDb,
          { id },
        );
      } catch {
        // Never reject: a rejection here left the Delete modal hung
        // with its button disabled forever (live bug 2026-12-05).
        return "delete-failed";
      }
      if (!res.ok) return res.error;
      const remaining = workspaces.filter((w) => w.id !== id);
      setWorkspaces(remaining);
      const nextId = remaining[0]?.id ?? null;
      setCurrentWorkspaceId(nextId);
      saveLastWorkspaceId(user?.id ?? null, nextId);
      return null;
    },
    [workspaces, user],
  );

  const setPublishingPaused = useCallback(
    async (paused: boolean): Promise<string | null> => {
      if (!currentWorkspaceId) return "no-workspace";
      if (appMode === "demo") {
        const next = loadDemoWorkspaces().map((w) =>
          w.id === currentWorkspaceId ? { ...w, publishingPaused: paused } : w,
        );
        saveDemoWorkspaces(next);
        setWorkspaces(next.map(demoWorkspaceToWorkspace));
        return null;
      }
      if (!isSupabaseConfigured || !supabase) return "kill-switch-save-failed";
      const { error } = await supabase.rpc("set_workspace_publishing_paused", {
        p_workspace_id: currentWorkspaceId,
        p_paused: paused,
      });
      if (error) return "kill-switch-save-failed";
      setWorkspaces((prev) =>
        prev.map((w) =>
          w.id === currentWorkspaceId ? { ...w, publishingPaused: paused } : w,
        ),
      );
      return null;
    },
    [currentWorkspaceId],
  );

  const inviteMember = useCallback(
    (email: string, role: Member["role"]): string | null => {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "invalid-email";
      if (appMode === "demo") {
        if (!currentWorkspaceId) return "no-workspace";
        const member: DemoMember = {
          id: newId("member"),
          email,
          role,
          status: "invited",
        };
        const next = [...loadDemoMembers(currentWorkspaceId), member];
        saveDemoMembers(next, currentWorkspaceId);
        setMembers(next);
        return null;
      }
      // Live mode: invites are stored in workspace_members via Supabase
      // (migration 0001) once the backend is connected; email delivery is a
      // Supabase Auth invite, added in a later phase.
      setMembers((prev) => [...prev, { id: newId("member"), email, role, status: "invited" }]);
      return null;
    },
    [appMode, currentWorkspaceId],
  );

  const value: AuthState = {
    mode: appMode,
    user,
    workspaces,
    currentWorkspace,
    members,
    signInDemo,
    signUp,
    signIn,
    signInWithGoogle,
    requestPasswordReset,
    signOut,
    createWorkspace,
    switchWorkspace,
    renameWorkspace,
    deleteWorkspace,
    inviteMember,
    setPublishingPaused,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
