// Real-format User-Agents with the categories they must get. Shared by the
// classifier tests, the analytics service tests and the sample data script.
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const ANDROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko)";

export const USER_AGENT_SAMPLES = [
  { name: "Chrome on Windows", userAgent: `${WINDOWS} Chrome/140.0.0.0 Safari/537.36`, device: "Desktop", browser: "Chrome" },
  { name: "Chrome on a Chromebook", userAgent: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36", device: "Desktop", browser: "Chrome" },
  { name: "Chrome on Android", userAgent: `${ANDROID} Chrome/140.0.0.0 Mobile Safari/537.36`, device: "Mobile", browser: "Chrome" },
  { name: "Chrome on an Android tablet", userAgent: `${ANDROID} Chrome/140.0.0.0 Safari/537.36`, device: "Tablet", browser: "Chrome" },
  { name: "Chrome on iPhone (CriOS)", userAgent: `${IPHONE} CriOS/140.0.7339.39 Mobile/15E148 Safari/604.1`, device: "Mobile", browser: "Chrome" },
  { name: "Safari on Mac", userAgent: `${MAC}/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15`, device: "Desktop", browser: "Safari" },
  { name: "Safari on iPhone", userAgent: `${IPHONE} Version/18.5 Mobile/15E148 Safari/604.1`, device: "Mobile", browser: "Safari" },
  { name: "Safari on an older iPad", userAgent: "Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1.2 Mobile/15E148 Safari/604.1", device: "Tablet", browser: "Safari" },
  { name: "Firefox on Linux", userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", device: "Desktop", browser: "Firefox" },
  { name: "Firefox on an Android tablet", userAgent: "Mozilla/5.0 (Android 14; Tablet; rv:140.0) Gecko/140.0 Firefox/140.0", device: "Tablet", browser: "Firefox" },
  { name: "Firefox on iPhone (FxiOS)", userAgent: `${IPHONE} FxiOS/140.0 Mobile/15E148 Safari/605.1.15`, device: "Mobile", browser: "Firefox" },
  { name: "Edge on Windows (Edg)", userAgent: `${WINDOWS} Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0`, device: "Desktop", browser: "Edge" },
  { name: "older Edge on Windows (Edge)", userAgent: `${WINDOWS} Chrome/70.0.3538.102 Safari/537.36 Edge/18.19042`, device: "Desktop", browser: "Edge" },
  { name: "Edge on Android (EdgA)", userAgent: `${ANDROID} Chrome/140.0.0.0 Mobile Safari/537.36 EdgA/140.0.0.0`, device: "Mobile", browser: "Edge" },
  { name: "Edge on iPhone (EdgiOS)", userAgent: `${IPHONE} Version/18.0 EdgiOS/140.0.0.0 Mobile/15E148 Safari/604.1`, device: "Mobile", browser: "Edge" },
  { name: "Opera on Mac (OPR)", userAgent: `${MAC}/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 OPR/124.0.0.0`, device: "Desktop", browser: "Opera" },
  { name: "Opera on iPhone (OPT)", userAgent: `${IPHONE} Version/18.5 Mobile/15E148 Safari/604.1 OPT/5.0.0`, device: "Mobile", browser: "Opera" },
  { name: "Samsung Internet", userAgent: `${ANDROID} SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36`, device: "Mobile", browser: "Samsung Internet" },
  { name: "Instagram on iPhone", userAgent: `${IPHONE} Mobile/15E148 Instagram 390.0.0.28.85 (iPhone15,2; iOS 18_5)`, device: "Mobile", browser: "Other" },
  { name: "a bare Mozilla/5.0", userAgent: "Mozilla/5.0", device: "Other", browser: "Other" },
] as const;
