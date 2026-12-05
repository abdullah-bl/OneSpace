import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { OnebaseClient, OnebaseProvider } from "onebase/react";
import { App } from "./App";
import { getLang, setLang, useLang } from "./i18n";
import "./index.css";

const client = new OnebaseClient(location.origin);

// index.html starts Arabic; the device's language applies before the first paint, the
// account's once it is known (App.tsx).
setLang(getLang());

/** A language change re-mounts the screens, so every t() reads the new language. */
function Root() {
  const lang = useLang();
  return <App key={lang} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OnebaseProvider client={client}>
      <Root />
    </OnebaseProvider>
  </StrictMode>,
);
