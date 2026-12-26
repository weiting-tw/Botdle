// Signing out in a stand-in for supabase-js, as signOut() in app.js uses it: the server is asked first, and `answer`
// is what comes of that; then the browser forgets the login. supabase-js.test.mjs has the real one.
export const signsOut = (answer) => ({
  getSession: async () => ({ data: { session: { access_token: "t" } }, error: null }),
  admin: { signOut: async (_token, scope) => await answer({ scope }) ?? { error: null } },
  signOut: async () => ({ error: null }),
});
