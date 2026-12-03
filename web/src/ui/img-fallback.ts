import { BRAND } from "../core/photos";

/**
 * A picture that does not load shows the Libertario logo, faint, on a light ground — never the
 * browser's broken-image icon or a dark hole. One listener for the whole app (errors do not bubble,
 * so it listens in the capture phase). An image that handles its own failure says `data-fallback="off"`.
 */
export function installImageFallback() {
  document.addEventListener(
    "error",
    (event) => {
      const img = event.target;
      if (!(img instanceof HTMLImageElement)) return;
      if (img.dataset.fallback === "off" || img.classList.contains("img-fallback")) return;
      img.classList.add("img-fallback");
      img.removeAttribute("srcset");
      img.src = BRAND.wordmark;
    },
    true,
  );
}
