// Screenshot gallery switcher (index.html)
const gallery = document.querySelector("[data-gallery]");

if (gallery) {
  const image = gallery.querySelector("[data-gallery-image]");
  const caption = gallery.querySelector("[data-gallery-caption]");
  const buttons = Array.from(gallery.querySelectorAll(".thumb"));

  buttons.forEach((button) => {
    button.addEventListener("click", () => {
      const src = button.getAttribute("data-src");
      const alt = button.getAttribute("data-alt");
      const label = button.getAttribute("data-caption");

      if (!src || !alt || !label || !image || !caption) {
        return;
      }

      image.setAttribute("src", src);
      image.setAttribute("alt", alt);
      caption.textContent = label;

      buttons.forEach((item) => {
        item.classList.toggle("is-active", item === button);
      });
    });
  });
}

// Accessible tab groups (enterprise-deployment.html & sso-saml.html)
document.querySelectorAll("[data-tabs]").forEach((group) => {
  const tabs = Array.from(group.querySelectorAll('[role="tab"]'));
  const panels = Array.from(group.querySelectorAll('[role="tabpanel"]'));

  function activate(targetTab) {
    const panelId = targetTab.getAttribute("aria-controls");
    tabs.forEach((tab) => {
      const selected = tab === targetTab;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
    panels.forEach((panel) => {
      panel.hidden = panel.id !== panelId;
    });
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => activate(tab));
    tab.addEventListener("keydown", (event) => {
      let nextIndex = -1;
      if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
      if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabs.length) % tabs.length;
      if (event.key === "Home") nextIndex = 0;
      if (event.key === "End") nextIndex = tabs.length - 1;
      if (nextIndex >= 0) {
        event.preventDefault();
        tabs[nextIndex].focus({ preventScroll: true });
        activate(tabs[nextIndex]);
      }
    });
  });
});

// Copy-to-clipboard buttons (silent confirmation microinteraction)
document.querySelectorAll("[data-copy-target]").forEach((button) => {
  button.addEventListener("click", async () => {
    const id = button.getAttribute("data-copy-target");
    const target = id ? document.getElementById(id) : null;
    if (!target) return;
    const text = target.textContent || "";
    try {
      await navigator.clipboard.writeText(text.trim());
      const original = button.textContent;
      button.textContent = "Copied";
      button.setAttribute("data-copied", "true");
      window.setTimeout(() => {
        button.textContent = original;
        button.removeAttribute("data-copied");
      }, 1600);
    } catch {
      // Fallback: ignore if clipboard API unavailable in non-HTTPS context.
    }
  });
});
