import axios from "axios";

// REQ-ACC-002. Any request can learn that the session ended. The gate then asks for the password.
export const sessionEnded = "operator-session-ended";
export const sessionRestored = "operator-session-restored";
export const announce = (name: string) => { window.dispatchEvent(new Event(name)); };

const url = "/api/session";

axios.interceptors.response.use(undefined, (error: unknown) => {
  if (axios.isAxiosError(error) && error.response?.status === 401 && error.config?.url !== url) announce(sessionEnded);
  return Promise.reject(error);
});

// Only a clear refusal means signed out. The app itself explains every other problem.
export async function isSignedIn() {
  try {
    await axios.get(url);
    return true;
  } catch (error: unknown) {
    return !(axios.isAxiosError(error) && error.response?.status === 401);
  }
}
export const signIn = (password: string) => axios.post(url, { password });
export const signOut = () => axios.delete(url);
