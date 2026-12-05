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
import { createLiveWorkspace, type WorkspaceDb } from "./workspaces";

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
  createWorkspace: (name: string) => Promise<string | null>;
  switchWorkspace: (id: string) => void;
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
    setCurrentWorkspaceId((prev) => prev ?? loaded[0]?.id ?? null);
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
    setCurrentWorkspaceId(demoWorkspaces[0]?.id ?? null);
    setMembers(loadDemoMembers());
    return undefined;
  }, []);

  const currentWorkspace = useMemo(
    () => workspaces.find((w) => w.id === currentWorkspaceId) ?? null,
    [workspaces, currentWorkspaceId],
  );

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
      const owner: DemoMember = {
        id: newId("member"),
        email,
        role: "owner",
        status: "active",
      };
      saveDemoMembers([owner]);
      setMembers([owner]);
    } else {
      setWorkspaces(existing.map(demoWorkspaceToWorkspace));
      setCurrentWorkspaceId(existing[0]?.id ?? null);
      setMembers(loadDemoMembers());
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
    async (name: string): Promise<string | null> => {
      if (appMode === "demo") {
        const ws: DemoWorkspace = { id: newId("ws"), name, role: "owner" };
        const next = [...loadDemoWorkspaces(), ws];
        saveDemoWorkspaces(next);
        setWorkspaces(next.map(demoWorkspaceToWorkspace));
        setCurrentWorkspaceId(ws.id);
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
        const res = await createLiveWorkspace(supabase as unknown as WorkspaceDb, {
          userId,
          name,
        });
        if (!res.ok) return res.error;
        // A freshly created workspace is never paused.
        const ws: Workspace = { ...res.workspace, publishingPaused: false };
        setWorkspaces((prev) => [...prev, ws]);
        setCurrentWorkspaceId(ws.id);
        setMembers((prev) =>
          prev.some((m) => m.email === userEmail && m.role === "owner")
            ? prev
            : [...prev, { id: newId("member"), email: userEmail, role: "owner", status: "active" }],
        );
        return null;
      }
      return "workspace-insert-failed";
    },
    [user],
  );

  const switchWorkspace = useCallback((id: string) => {
    setCurrentWorkspaceId(id);
  }, []);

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
        const member: DemoMember = {
          id: newId("member"),
          email,
          role,
          status: "invited",
        };
        const next = [...loadDemoMembers(), member];
        saveDemoMembers(next);
        setMembers(next);
        return null;
      }
      // Live mode: invites are stored in workspace_members via Supabase
      // (migration 0001) once the backend is connected; email delivery is a
      // Supabase Auth invite, added in a later phase.
      setMembers((prev) => [...prev, { id: newId("member"), email, role, status: "invited" }]);
      return null;
    },
    [],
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
