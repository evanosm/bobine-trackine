// Carte « En cours » (progression, temps restant, Annuler), la même dans le lanceur et dans
// l'espace de suivi : elle reste visible tant qu'un calcul tourne, même sans clip choisi.
import { bobine } from "@bobine/plugin-sdk";
import { formatDuration, say, type TextKey } from "./i18n";
import { type Action, type Job, remaining } from "./options";

/** Titre du calcul de chaque outil (« Suivre », « Stabiliser »…). */
export const JOB_TITLES: Record<Action, TextKey> = {
  stabilize: "runStabilize",
  follow: "runFollow",
  track: "runTrack",
  mask: "runMask",
  surface: "runSurface",
  camera: "runCamera",
};

/**
 * Branche la carte dont la racine est `root` (éléments repérés par leur classe) ; renvoie la
 * fonction qui la dessine pour un calcul (`null` : cachée). Le temps restant suit chaque seconde.
 */
export function jobCard(root: HTMLElement): (job: Job | null) => void {
  const part = <T extends HTMLElement>(name: string) => root.querySelector(`.${name}`) as T;
  const title = part<HTMLElement>("job-title");
  const name = part<HTMLElement>("job-name");
  const bar = part<HTMLElement>("job-bar");
  const fill = part<HTMLElement>("job-fill");
  const status = part<HTMLElement>("job-status");
  const cancel = part<HTMLButtonElement>("job-cancel");
  title.textContent = say("jobTitle");
  cancel.textContent = say("jobCancel");
  let current: Job | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;

  function draw(job: Job | null): void {
    current = job;
    root.hidden = job === null;
    clearInterval(timer);
    if (!job) return;
    timer = setInterval(() => draw(current), 1000);
    name.textContent = `${say(JOB_TITLES[job.action])} · ${job.name}`;
    name.title = job.name;
    const known = job.progress !== null;
    bar.toggleAttribute("data-indeterminate", !known);
    const percent = Math.round((job.progress ?? 0) * 100);
    fill.style.transform = known ? `scaleX(${job.progress})` : "";
    if (known) bar.setAttribute("aria-valuenow", String(percent));
    else bar.removeAttribute("aria-valuenow");
    const left = remaining(job, Date.now());
    status.textContent = job.cancelling
      ? say("jobCancelling")
      : !known
        ? say("jobPreparing")
        : left === null
          ? say("jobPercent", { percent })
          : say("jobLeft", { percent, time: formatDuration(left) });
    cancel.disabled = job.cancelling;
  }

  cancel.addEventListener("click", () => {
    if (!current || current.cancelling) return;
    draw({ ...current, cancelling: true });
    void bobine.post({ type: "cancel" }).catch(() => undefined);
  });
  return draw;
}
