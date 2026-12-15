import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import "./index.css";

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class StudioErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || "Неочаквана грешка в браузъра",
    };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            minHeight: "100vh",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 14,
            padding: 24,
            background: "#090b10",
            color: "#f8fafc",
            textAlign: "center",
            fontFamily: "Manrope, system-ui, sans-serif",
          }}
        >
          <h2 style={{ margin: 0, fontSize: 18 }}>IS AUTO Студио — възстановяване</h2>
          <p style={{ margin: 0, maxWidth: 420, fontSize: 13.5, color: "#94a3b8" }}>
            {this.state.message}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              padding: "10px 18px",
              borderRadius: 10,
              border: "none",
              background: "#e11d48",
              color: "#fff",
              fontWeight: 700,
              cursor: "pointer",
            }}
          >
            Презареди студиото
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <StudioErrorBoundary>
      <App />
    </StudioErrorBoundary>
  </React.StrictMode>,
);
