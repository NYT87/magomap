// The site header's menu button on narrow screens, and its bottom line, shown only once the page has scrolled.
import "@nyt87/ui/menu";

const header = document.querySelector(".ds-header");
const mark = () => header?.toggleAttribute("data-scrolled", scrollY > 0);
addEventListener("scroll", mark, { passive: true });
mark();
