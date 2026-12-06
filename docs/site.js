// Screenshot gallery switcher with category filters & prev/next controls (index.html)
const gallery = document.querySelector("[data-gallery]");

if (gallery) {
  const image = gallery.querySelector("[data-gallery-image]");
  const caption = gallery.querySelector("[data-gallery-caption]");
  const summary = gallery.querySelector("[data-gallery-summary]");
  const counter = gallery.querySelector("[data-gallery-counter]");
  const prevBtn = gallery.querySelector("[data-gallery-prev]");
  const nextBtn = gallery.querySelector("[data-gallery-next]");
  const filterButtons = Array.from(gallery.querySelectorAll("[data-gallery-filter]"));
  const thumbs = Array.from(gallery.querySelectorAll(".thumb"));

  let activeCategory = "all";

  function visibleThumbs() {
    return thumbs.filter((btn) => !btn.hidden);
  }

  function selectThumb(button, { scrollThumb = false } = {}) {
    const src = button.getAttribute("data-src");
    const alt = button.getAttribute("data-alt");
    const label = button.getAttribute("data-caption");
    const desc = button.getAttribute("data-summary") || "";

    if (!src || !alt || !label || !image || !caption) return;

    image.setAttribute("src", src);
    image.setAttribute("alt", alt);
    caption.textContent = label;
    if (summary) summary.textContent = desc;

    thumbs.forEach((item) => {
      const active = item === button;
      item.classList.toggle("is-active", active);
      item.setAttribute("aria-pressed", String(active));
    });

    const visible = visibleThumbs();
    const index = visible.indexOf(button);
    if (counter && index >= 0) {
      counter.textContent = `${index + 1} / ${visible.length}`;
    }

    if (scrollThumb) {
      button.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
    }
  }

  function step(delta) {
    const visible = visibleThumbs();
    if (visible.length === 0) return;
    const currentIndex = Math.max(
      0,
      visible.findIndex((btn) => btn.classList.contains("is-active")),
    );
    const nextIndex = (currentIndex + delta + visible.length) % visible.length;
    selectThumb(visible[nextIndex], { scrollThumb: true });
  }

  thumbs.forEach((button) => {
    button.addEventListener("click", () => selectThumb(button));
  });

  if (prevBtn) prevBtn.addEventListener("click", () => step(-1));
  if (nextBtn) nextBtn.addEventListener("click", () => step(1));

  filterButtons.forEach((filterBtn) => {
    filterBtn.addEventListener("click", () => {
      activeCategory = filterBtn.getAttribute("data-gallery-filter") || "all";
      filterButtons.forEach((btn) => {
        const selected = btn === filterBtn;
        btn.setAttribute("aria-pressed", String(selected));
        btn.classList.toggle("is-active", selected);
      });

      thumbs.forEach((btn) => {
        const cat = btn.getAttribute("data-category") || "core";
        btn.hidden = activeCategory !== "all" && cat !== activeCategory;
      });

      const visible = visibleThumbs();
      if (visible.length > 0) {
        const currentVisible = visible.find((btn) => btn.classList.contains("is-active"));
        selectThumb(currentVisible || visible[0]);
      }
    });
  });

  const initial = visibleThumbs().find((btn) => btn.classList.contains("is-active")) || thumbs[0];
  if (initial) selectThumb(initial);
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

// Close mobile navigation drawer on link selection, outside click, or Escape
const mobileMenus = Array.from(document.querySelectorAll(".doc-mobile-menu"));
if (mobileMenus.length > 0) {
  mobileMenus.forEach((menu) => {
    menu.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => {
        menu.removeAttribute("open");
      });
    });
  });

  document.addEventListener("click", (event) => {
    mobileMenus.forEach((menu) => {
      if (menu.hasAttribute("open") && !menu.contains(event.target)) {
        menu.removeAttribute("open");
      }
    });
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      mobileMenus.forEach((menu) => menu.removeAttribute("open"));
    }
  });
}
