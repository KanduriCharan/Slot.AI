import { Component, signal, computed, inject, ViewChild, ElementRef, HostListener } from '@angular/core';
import { NgClass, NgFor, NgIf } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { SpinResultService } from '../services/spin-result.service';

const GOLDEN_TICKET = 'GOLDEN_TICKET';
const FREE_SPINS_AWARDED = 8;
const FREE_SPINS_RETRIGGER = 5;
const FREE_GAME_MULTIPLIER = 2;
const NEAR_MISS_MAX_GAP = 3;
const SOUND_STORAGE_KEY = 'slotai_sound_on';
const SOUND_STORAGE_KEY_LEGACY = 'funnyreels_sound_on';
const WIN_STREAK_MIN_SCORE = 55;

function readSlotaiSoundPreference(): boolean {
  if (typeof localStorage === 'undefined') return true;
  const v = localStorage.getItem(SOUND_STORAGE_KEY);
  if (v !== null) return v !== '0';
  const legacy = localStorage.getItem(SOUND_STORAGE_KEY_LEGACY);
  if (legacy !== null) return legacy !== '0';
  return true;
}

export type WinCelebration = 'none' | 'spark' | 'nice' | 'great' | 'huge' | 'epic';

function nextPayoutThreshold(score: number): number | null {
  if (score >= 85) return null;
  if (score >= 70) return 85;
  if (score >= 55) return 70;
  if (score >= 49) return 55;
  return 49;
}

function nearMissHint(score: number): string | null {
  const next = nextPayoutThreshold(score);
  if (next === null) return null;
  const gap = next - score;
  if (gap <= 0 || gap > NEAR_MISS_MAX_GAP) return null;
  return `So close — only ${gap}% shy of the next tier (${next}%+).`;
}

function celebrationForSpin(
  similarityScore: number,
  goldenTicketTrigger: boolean,
  finalWin: number
): WinCelebration {
  if (goldenTicketTrigger) return 'epic';
  if (similarityScore >= 85) return 'epic';
  if (similarityScore >= 70) return 'huge';
  if (similarityScore >= 55) return 'great';
  if (finalWin > 0) return 'nice';
  if (similarityScore >= 45) return 'spark';
  return 'none';
}

function buildExpandedReel(base: readonly string[], pool: readonly string[]): string[] {
  const existing = new Set(base);
  const candidates = pool.filter(symbol => !existing.has(symbol));
  const guaranteed = candidates.includes(GOLDEN_TICKET) ? [GOLDEN_TICKET] : [];
  const randomCandidates = candidates.filter(symbol => symbol !== GOLDEN_TICKET);
  const randomExtra = [...randomCandidates]
    .sort(() => Math.random() - 0.5)
    .slice(0, Math.max(0, 2 - guaranteed.length));
  const extra = [...guaranteed, ...randomExtra];
  return [...base, ...extra];
}

// Reel 1: The Vibe (Art Style) - expanded to 7 symbols from pool
const REEL_1_SYMBOLS = buildExpandedReel(
  ['Cyberpunk', 'Watercolor', 'Gothic', 'Steampunk', 'Pixel Art'],
  ['Cyberpunk', 'Watercolor', 'Gothic', 'Steampunk', 'Pixel Art', 'Neon Noir', 'Retro Wave', 'Oil Painting', GOLDEN_TICKET]
);
// Reel 2: The Hero (Subject) - expanded to 7 symbols from pool
const REEL_2_SYMBOLS = buildExpandedReel(
  ['Astronaut', 'Samurai', 'Wizard', 'Robot', 'Alien'],
  ['Astronaut', 'Samurai', 'Wizard', 'Robot', 'Alien', 'Ninja', 'Pirate', 'Viking', GOLDEN_TICKET]
);
// Reel 3: The Interaction (Verb + Preposition) - expanded to 7 symbols from pool
const REEL_3_SYMBOLS = buildExpandedReel(
  ['holding a', 'fighting a', 'eating a', 'riding a', 'floating near a'],
  ['holding a', 'fighting a', 'eating a', 'riding a', 'floating near a', 'juggling a', 'summoning a', 'painting a', GOLDEN_TICKET]
);
// Reel 4: The Twist (Attribute) - expanded to 7 symbols from pool
const REEL_4_SYMBOLS = buildExpandedReel(
  ['glowing', 'burning', 'frozen', 'giant', 'golden'],
  ['glowing', 'burning', 'frozen', 'giant', 'golden', 'neon', 'ancient', 'crystalized', GOLDEN_TICKET]
);
// Reel 5: The Prize (Object) - expanded to 7 symbols from pool
const REEL_5_SYMBOLS = buildExpandedReel(
  ['Sword', 'Planet', 'Pizza', 'Dragon', 'Crystal'],
  ['Sword', 'Planet', 'Pizza', 'Dragon', 'Crystal', 'Treasure', 'Comet', 'Crown', GOLDEN_TICKET]
);

const REEL_SYMBOLS = [REEL_1_SYMBOLS, REEL_2_SYMBOLS, REEL_3_SYMBOLS, REEL_4_SYMBOLS, REEL_5_SYMBOLS];

const BET_OPTIONS = [2.00, 5.00, 10.00, 25.00];

const STRIP_LENGTH = 7;
const CELL_HEIGHT_PX = 90;
const REEL_GAP_PX = 6;
const TARGET_INDEX = 3; // middle target in 7-cell strip
const STOP_OFFSET_CELLS = 2; // final offset shows middle row = strip[TARGET_INDEX]

/** Payout tiers: match % → multiplier (must match server scoreToMultiplier). */
const PAYOUT_TABLE: { match: string; multiplier: string }[] = [
  { match: '85–100%', multiplier: '5×' },
  { match: '70–84%', multiplier: '3×' },
  { match: '55–69%', multiplier: '2×' },
  { match: '49–54%', multiplier: '1×' },
  { match: '0–48%', multiplier: '0×' },
];

@Component({
  selector: 'app-slot-machine',
  standalone: true,
  imports: [NgClass, NgFor, NgIf, FormsModule],
  templateUrl: './slot-machine.component.html',
  styleUrl: './slot-machine.component.scss'
})
export class SlotMachineComponent {
  readonly reelsCount = 5;
  readonly rowsCount = 3;
  readonly cellHeightPx = CELL_HEIGHT_PX;
  readonly betOptions = BET_OPTIONS;
  readonly payoutTable = PAYOUT_TABLE;

  /** Dev-only: force Golden Ticket line on localhost. */
  readonly showDebugTools =
    typeof location !== 'undefined' &&
    (location.hostname === 'localhost' || location.hostname === '127.0.0.1');

  readonly confettiIndices = Array.from({ length: 18 }, (_, i) => i);

  soundEnabled = signal(readSlotaiSoundPreference());
  winCelebration = signal<WinCelebration>('none');
  nearMissToast = signal('');
  sessionBestMatch = signal(0);
  sessionBestWin = signal(0);
  winningStreak = signal(0);
  hotStreak = signal(0);
  shareFeedback = signal('');
  private audioCtx: AudioContext | null = null;
  private nearMissClearTimer: ReturnType<typeof setTimeout> | null = null;
  private celebrationClearTimer: ReturnType<typeof setTimeout> | null = null;

  /** Home screen: true until user completes "slide to play". */
  showHomeScreen = signal(true);
  /** Slide progress 0–100. When >= 95 and release, start game. */
  slideProgress = signal(0);
  private isDraggingSlide = false;
  @ViewChild('slideTrackRef') slideTrackRef?: ElementRef<HTMLElement>;

  balance = signal(1_000_000);
  bet = signal(2.00);
  winAmount = signal(0);
  lastWin = signal(0);
  isSpinning = signal(false);
  isFreeGamesActive = signal(false);
  freeSpinsLeft = signal(0);
  freeGamesMultiplier = signal(FREE_GAME_MULTIPLIER);
  freeGamesTriggerMessage = signal('');
  showFreeGamesCounter = signal(false);
  clearFreeGamesCounterOnNextBaseLanding = signal(false);

  // Strip per reel: 7 symbols each
  reelStrips = signal<string[][]>([
    [...REEL_1_SYMBOLS],
    [...REEL_2_SYMBOLS],
    [...REEL_3_SYMBOLS],
    [...REEL_4_SYMBOLS],
    [...REEL_5_SYMBOLS]
  ]);

  reels = signal<string[][]>([
    [REEL_1_SYMBOLS[0], REEL_1_SYMBOLS[1], REEL_1_SYMBOLS[2]],
    [REEL_2_SYMBOLS[0], REEL_2_SYMBOLS[1], REEL_2_SYMBOLS[2]],
    [REEL_3_SYMBOLS[0], REEL_3_SYMBOLS[1], REEL_3_SYMBOLS[2]],
    [REEL_4_SYMBOLS[0], REEL_4_SYMBOLS[1], REEL_4_SYMBOLS[2]],
    [REEL_5_SYMBOLS[0], REEL_5_SYMBOLS[1], REEL_5_SYMBOLS[2]]
  ]);

  reelSpinning = signal<boolean[]>([false, false, false, false, false]);
  reelTargets = signal<string[]>([]);
  // translateY in px for each reel strip (for stop animation)
  reelTranslateY = signal<number[]>([0, 0, 0, 0, 0]);

  /**
   * User's scene description from the textarea.
   * - Updated on every keystroke via (ngModelChange)="expectationText.set($event)".
   * - On Spin we copy it into spinExpectationText and send that to the backend for "From your description" image.
   */
  expectationText = signal('');

  showInfoModal = signal(false);

  /** Result popup: show when both images are ready after a spin. */
  showResultModal = signal(false);
  /** Toggle similarities section inside the result modal. */
  showSimilaritiesInModal = signal(false);

  /** Last backend result: reel image, user image, similarity, similarities list. */
  lastSpinResult = signal<{
    imageUrl?: string;
    imageBase64?: string;
    imageMimeType?: string;
    userImageUrl?: string;
    userImageBase64?: string;
    userImageMimeType?: string;
    similarityScore: number;
    similarities: string[];
    billingLimitReached?: boolean;
    userImageError?: string;
  } | null>(null);
  isCheckingWin = signal(false);

  /** Data URL for the reel-generated image. */
  reelImageSrc = computed(() => {
    const r = this.lastSpinResult();
    if (!r) return null;
    if (r.imageBase64) return `data:${r.imageMimeType || 'image/png'};base64,${r.imageBase64}`;
    return r.imageUrl ?? null;
  });

  /** Data URL for the user-description-generated image. */
  userImageSrc = computed(() => {
    const r = this.lastSpinResult();
    if (!r) return null;
    if (r.userImageBase64) return `data:${r.userImageMimeType || 'image/png'};base64,${r.userImageBase64}`;
    return r.userImageUrl ?? null;
  });

  /** True only when we have both reel and user images — show comparison only then. */
  bothImagesReady = computed(() => !!(this.reelImageSrc() && this.userImageSrc()));

  private spinResultService = inject(SpinResultService);

  balanceFormatted = computed(() => `$${this.balance().toLocaleString('en-GB', { minimumFractionDigits: 2 })}`);
  betFormatted = computed(() => `$${this.bet().toFixed(2)}`);
  winFormatted = computed(() => this.winAmount() > 0 ? `$${this.winAmount().toLocaleString('en-GB', { minimumFractionDigits: 2 })}` : '');
  lastWinFormatted = computed(() =>
    this.lastWin() > 0 ? `$${this.lastWin().toLocaleString('en-GB', { minimumFractionDigits: 2 })}` : ''
  );

  /** CSS classes on `.slot-inner` for win celebration juice. */
  celebrationClasses = computed<Record<string, boolean>>(() => {
    const c = this.winCelebration();
    if (c === 'none') return {};
    return { [`celebration-${c}`]: true };
  });

  getWordClass(word: string): Record<string, boolean> {
    if (word === GOLDEN_TICKET) {
      return { 'word-ticket': true };
    }
    const hash = word.split('').reduce((a, c) => ((a << 5) - a + c.charCodeAt(0)) | 0, 0);
    const idx = Math.abs(hash) % 4;
    return {
      'word-gold': idx === 0,
      'word-blue': idx === 1,
      'word-green': idx === 2,
      'word-purple': idx === 3
    };
  }

  setBet(amount: number): void {
    this.bet.set(amount);
  }

  isSelectedBet(amount: number): boolean {
    return Math.abs(this.bet() - amount) < 0.001;
  }

  /** Info modal: 'howto' = first screen, 'payout' = payout table screen. */
  infoModalScreen = signal<'howto' | 'payout'>('howto');

  openInfoModal(): void {
    this.infoModalScreen.set('howto');
    this.showInfoModal.set(true);
  }

  closeInfoModal(): void {
    this.showInfoModal.set(false);
    this.infoModalScreen.set('howto');
  }

  showPayoutScreen(): void {
    this.infoModalScreen.set('payout');
  }

  showHowToScreen(): void {
    this.infoModalScreen.set('howto');
  }

  startSlideDrag(e?: Event): void {
    e?.preventDefault();
    this.isDraggingSlide = true;
  }

  @HostListener('document:mousemove', ['$event'])
  onDocMouseMove(e: MouseEvent): void {
    if (!this.isDraggingSlide) return;
    this.updateSlidePosition(e.clientX);
  }

  @HostListener('document:mouseup')
  onDocMouseUp(): void {
    if (!this.isDraggingSlide) return;
    this.isDraggingSlide = false;
    if (this.slideProgress() >= 95) {
      this.startGame();
    } else {
      this.slideProgress.set(0);
    }
  }

  @HostListener('document:touchmove', ['$event'])
  onDocTouchMove(e: TouchEvent): void {
    if (!this.isDraggingSlide || !e.touches.length) return;
    e.preventDefault();
    this.updateSlidePosition(e.touches[0].clientX);
  }

  @HostListener('document:touchend')
  onDocTouchEnd(): void {
    if (!this.isDraggingSlide) return;
    this.isDraggingSlide = false;
    if (this.slideProgress() >= 95) {
      this.startGame();
    } else {
      this.slideProgress.set(0);
    }
  }

  private updateSlidePosition(clientX: number): void {
    const el = this.slideTrackRef?.nativeElement;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const pct = Math.max(0, Math.min(100, ((clientX - r.left) / r.width) * 100));
    this.slideProgress.set(pct);
  }

  startGame(): void {
    this.showHomeScreen.set(false);
    this.slideProgress.set(0);
  }

  closeResultModal(): void {
    this.showResultModal.set(false);
    this.showSimilaritiesInModal.set(false);
  }

  /** Reopen the result modal to view the last spin's images and score (saved after close). */
  openResultModal(): void {
    if (this.bothImagesReady()) {
      this.showResultModal.set(true);
      this.showSimilaritiesInModal.set(false);
    }
  }

  /** True when there is a saved result (both images) and the modal is closed — show "View results" button. */
  hasSavedResults = computed(() =>
    !!this.bothImagesReady() && !this.showResultModal() && !this.isCheckingWin()
  );

  toggleSimilarities(): void {
    this.showSimilaritiesInModal.update(v => !v);
  }

  onExpectationInput(e: Event): void {
    const target = e.target as HTMLTextAreaElement;
    if (target) this.expectationText.set(target.value);
  }

  /** Build expectation text from one random symbol per reel strip (Vibe + Hero + Interaction + Twist + Prize). */
  autoGenerateExpectation(): void {
    const pickReadable = (arr: readonly string[]) => {
      const filtered = arr.filter(s => s !== GOLDEN_TICKET);
      const pool = filtered.length ? filtered : [...arr];
      return pool[Math.floor(Math.random() * pool.length)];
    };
    const vibe = pickReadable(REEL_1_SYMBOLS);
    const hero = pickReadable(REEL_2_SYMBOLS);
    const interaction = pickReadable(REEL_3_SYMBOLS);
    const twist = pickReadable(REEL_4_SYMBOLS);
    const prize = pickReadable(REEL_5_SYMBOLS);
    const sentence = `${vibe} ${hero} ${interaction} ${twist} ${prize}.`;
    this.expectationText.set(sentence);
  }

  getReelStrip(reelIdx: number): string[] {
    return this.reelStrips()[reelIdx] ?? [];
  }

  getReelTranslateY(reelIdx: number): number {
    return this.reelTranslateY()[reelIdx] ?? 0;
  }

  get cellHeightWithGap(): number {
    return CELL_HEIGHT_PX + REEL_GAP_PX;
  }

  /** Nudge reel up (show one position higher). */
  nudgeUp(reelIdx: number): void {
    if (this.isSpinning() || !this.canNudgeUp(reelIdx)) return;
    const step = CELL_HEIGHT_PX + REEL_GAP_PX;
    this.reelTranslateY.update(offsets => {
      const next = [...offsets];
      next[reelIdx] = Math.min(0, (next[reelIdx] ?? 0) + step);
      return next;
    });
    this.syncReelsFromTranslate();
  }

  /** Nudge reel down (show one position lower). */
  nudgeDown(reelIdx: number): void {
    if (this.isSpinning() || !this.canNudgeDown(reelIdx)) return;
    const step = CELL_HEIGHT_PX + REEL_GAP_PX;
    const maxOffset = -(STRIP_LENGTH - 3) * step;
    this.reelTranslateY.update(offsets => {
      const next = [...offsets];
      next[reelIdx] = Math.max(maxOffset, (next[reelIdx] ?? 0) - step);
      return next;
    });
    this.syncReelsFromTranslate();
  }

  private syncReelsFromTranslate(): void {
    const step = CELL_HEIGHT_PX + REEL_GAP_PX;
    const strips = this.reelStrips();
    const offsets = this.reelTranslateY();
    const reels = strips.map((strip, r) => {
      const offset = offsets[r] ?? 0;
      const firstIdx = Math.round(-offset / step);
      const i = Math.max(0, Math.min(firstIdx, strip.length - 3));
      return [strip[i], strip[i + 1], strip[i + 2]];
    });
    this.reels.set(reels);
  }

  canNudgeUp(reelIdx: number): boolean {
    const current = this.reelTranslateY()[reelIdx] ?? 0;
    return current < 0;
  }

  canNudgeDown(reelIdx: number): boolean {
    const step = CELL_HEIGHT_PX + REEL_GAP_PX;
    const maxOffset = -(STRIP_LENGTH - 3) * step;
    const current = this.reelTranslateY()[reelIdx] ?? 0;
    return current > maxOffset;
  }

  /** Captured when user clicks Spin; this value is sent to the backend for user-image generation. */
  private spinExpectationText = '';

  @ViewChild('expectationTextarea') expectationTextareaRef?: ElementRef<HTMLTextAreaElement>;

  spin(): void {
    this.startSpin(false, false);
  }

  /** Debug spin: same flow as normal spin, but forces trigger landing symbols. */
  debugSpin(): void {
    this.startSpin(true, false);
  }

  private startSpin(forceGoldenTicketRun: boolean, skipBalanceDeduction: boolean): void {
    if (this.isSpinning()) return;
    const bal = this.balance();
    const b = this.bet();
    const isFreeSpin = this.isFreeGamesActive() && this.freeSpinsLeft() > 0;
    if (!isFreeSpin && !skipBalanceDeduction && bal < b) return;

    // Capture description from signal (ngModel) or directly from textarea DOM so we always send what the user sees
    const fromSignal = (this.expectationText() || '').trim();
    const fromDom = this.expectationTextareaRef?.nativeElement?.value?.trim() ?? '';
    this.spinExpectationText = fromSignal || fromDom;
    this.clearEphemeralSpinUi();
    this.isSpinning.set(true);
    this.winAmount.set(0);
    this.playSpinStartSound();
    if (isFreeSpin) {
      this.freeSpinsLeft.update(count => Math.max(0, count - 1));
    } else if (!skipBalanceDeduction) {
      this.balance.set(bal - b);
    }

    const symbolsPerReel = REEL_SYMBOLS;
    const targets = symbolsPerReel.map(syms => syms[Math.floor(Math.random() * syms.length)]);
    if (forceGoldenTicketRun) {
      targets[0] = GOLDEN_TICKET;
      targets[1] = GOLDEN_TICKET;
      targets[2] = GOLDEN_TICKET;
    }
    this.reelTargets.set(targets);

    const strips = this.reelStrips().map((_, reelIdx) => {
      const syms = symbolsPerReel[reelIdx];
      const strip = [...syms];
      strip[TARGET_INDEX] = targets[reelIdx];
      return strip;
    });
    this.reelStrips.set(strips);
    this.reelTranslateY.set([0, 0, 0, 0, 0]);
    this.reelSpinning.set([true, true, true, true, true]);

    const cellWithGap = CELL_HEIGHT_PX + REEL_GAP_PX;
    const finalOffset = -STOP_OFFSET_CELLS * cellWithGap;

    // Stop reels one after the other with visible stagger
    const stopDelay = 550;

    [0, 1, 2, 3, 4].forEach((reelIdx, i) => {
      setTimeout(() => {
        this.reelTranslateY.update(offsets => {
          const next = [...offsets];
          next[reelIdx] = finalOffset;
          return next;
        });
        this.reelSpinning.update(s => {
          const next = [...s];
          next[reelIdx] = false;
          return next;
        });
        if (i === 4) {
          setTimeout(() => this.finishSpin(targets, isFreeSpin), 400);
        }
      }, 800 + i * stopDelay);
    });
  }

  private finishSpin(_targets: string[], wasFreeSpin: boolean): void {
    this.isSpinning.set(false);
    const reels = this.reelStrips().map(strip => [strip[2], strip[3], strip[4]]);
    this.reels.set(reels);
    const midRow = reels.map(r => r[1]);
    const shouldTriggerFreeGames = this.hasThreeConsecutiveGoldenTickets(midRow);
    this.lastSpinResult.set(null);
    if (shouldTriggerFreeGames) {
      // Golden Ticket trigger path skips image generation/similarity checks.
      this.isCheckingWin.set(false);
      this.lastWin.set(0);
      this.winAmount.set(0);
      this.winningStreak.set(0);
      this.hotStreak.set(0);
      this.showResultModal.set(false);
      this.showSimilaritiesInModal.set(false);

      const celebration = celebrationForSpin(0, true, 0);
      this.winCelebration.set(celebration);
      this.scheduleCelebrationClear();
      this.playWinSound(celebration);
      this.pulseHaptics(celebration, true);

      if (!this.isFreeGamesActive()) {
        this.startFreeGames();
      } else {
        this.extendFreeGames(FREE_SPINS_RETRIGGER);
      }
      return;
    }
    this.isCheckingWin.set(true);

    const fromDom = (this.expectationTextareaRef?.nativeElement?.value ?? '').trim();
    const description = (this.spinExpectationText || this.expectationText() || fromDom || '').trim();

    this.spinResultService
      .checkWin({
        reelStops: midRow,
        expectationText: description,
        betAmount: this.bet(),
      })
      .subscribe(res => {
        this.isCheckingWin.set(false);
        this.lastSpinResult.set({
          imageUrl: res.imageUrl,
          imageBase64: res.imageBase64,
          imageMimeType: res.imageMimeType,
          userImageUrl: res.userImageUrl,
          userImageBase64: res.userImageBase64,
          userImageMimeType: res.userImageMimeType,
          similarityScore: res.similarityScore,
          similarities: res.similarities ?? [],
          billingLimitReached: res.billingLimitReached,
          userImageError: res.userImageError,
        });
        const spinMultiplier = this.isFreeGamesActive() ? this.freeGamesMultiplier() : 1;
        const finalWin = res.winAmount * spinMultiplier;
        this.lastWin.set(finalWin);
        this.winAmount.set(finalWin);
        this.balance.update(b => b + finalWin);

        const score = res.similarityScore;
        this.sessionBestMatch.update(best => Math.max(best, score));
        if (finalWin > this.sessionBestWin()) {
          this.sessionBestWin.set(finalWin);
        }
        if (finalWin > 0) {
          this.winningStreak.update(s => s + 1);
        } else {
          this.winningStreak.set(0);
        }
        if (score >= WIN_STREAK_MIN_SCORE) {
          this.hotStreak.update(s => s + 1);
        } else {
          this.hotStreak.set(0);
        }

        const celebration = celebrationForSpin(score, shouldTriggerFreeGames, finalWin);
        this.winCelebration.set(celebration);
        this.scheduleCelebrationClear();

        const miss = nearMissHint(score);
        if (miss && celebration === 'none') {
          this.showNearMissToast(miss);
        } else if (miss && celebration === 'spark') {
          this.showNearMissToast(miss);
        }

        this.playWinSound(celebration);
        this.pulseHaptics(celebration, shouldTriggerFreeGames);

        if (shouldTriggerFreeGames) {
          if (!this.isFreeGamesActive()) {
            this.startFreeGames();
          } else {
            this.extendFreeGames(FREE_SPINS_RETRIGGER);
          }
        } else if (this.isFreeGamesActive() && this.freeSpinsLeft() === 0) {
          this.endFreeGames();
        }
        if (!wasFreeSpin && this.clearFreeGamesCounterOnNextBaseLanding() && !shouldTriggerFreeGames) {
          this.showFreeGamesCounter.set(false);
          this.clearFreeGamesCounterOnNextBaseLanding.set(false);
          this.freeGamesTriggerMessage.set('');
        }
        if (res.imageBase64 && res.userImageBase64) {
          this.showResultModal.set(true);
          this.showSimilaritiesInModal.set(false);
        }
      });
  }

  private hasThreeConsecutiveGoldenTickets(middleRow: string[]): boolean {
    let streak = 0;
    for (const symbol of middleRow) {
      streak = symbol === GOLDEN_TICKET ? streak + 1 : 0;
      if (streak >= 3) return true;
    }
    return false;
  }

  private startFreeGames(): void {
    this.isFreeGamesActive.set(true);
    this.freeSpinsLeft.set(FREE_SPINS_AWARDED);
    this.freeGamesMultiplier.set(FREE_GAME_MULTIPLIER);
    this.showFreeGamesCounter.set(true);
    this.clearFreeGamesCounterOnNextBaseLanding.set(false);
    this.freeGamesTriggerMessage.set(`Golden Ticket triggered! ${FREE_SPINS_AWARDED} free spins at ${FREE_GAME_MULTIPLIER}x.`);
  }

  private endFreeGames(): void {
    this.isFreeGamesActive.set(false);
    this.freeSpinsLeft.set(0);
    this.freeGamesMultiplier.set(FREE_GAME_MULTIPLIER);
    this.clearFreeGamesCounterOnNextBaseLanding.set(true);
    this.freeGamesTriggerMessage.set('Free games complete. Counter clears after next base spin lands.');
  }

  private extendFreeGames(extra: number): void {
    this.freeSpinsLeft.update(n => n + extra);
    this.freeGamesTriggerMessage.set(`Golden Ticket retrigger! +${extra} free spins.`);
  }

  toggleSound(): void {
    const next = !this.soundEnabled();
    this.soundEnabled.set(next);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SOUND_STORAGE_KEY, next ? '1' : '0');
    }
  }

  copyBrag(): void {
    const text = this.buildBragText();
    if (!text) return;
    this.shareFeedback.set('');
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(() => {
        this.shareFeedback.set('Copied to clipboard.');
        setTimeout(() => this.shareFeedback.set(''), 2500);
      });
    } else {
      this.shareFeedback.set('Copy not supported in this browser.');
      setTimeout(() => this.shareFeedback.set(''), 2500);
    }
  }

  buildBragText(): string {
    const r = this.lastSpinResult();
    if (!r) return '';
    const win = this.lastWin();
    const winPart = win > 0 ? ` I won ${this.lastWinFormatted()} on slot.AI.` : '';
    return `slot.AI — ${r.similarityScore}% match between my reels scene and my description.${winPart}`;
  }

  private clearEphemeralSpinUi(): void {
    if (this.nearMissClearTimer) {
      clearTimeout(this.nearMissClearTimer);
      this.nearMissClearTimer = null;
    }
    if (this.celebrationClearTimer) {
      clearTimeout(this.celebrationClearTimer);
      this.celebrationClearTimer = null;
    }
    this.nearMissToast.set('');
    this.winCelebration.set('none');
  }

  private showNearMissToast(message: string): void {
    if (this.nearMissClearTimer) clearTimeout(this.nearMissClearTimer);
    this.nearMissToast.set(message);
    this.nearMissClearTimer = setTimeout(() => {
      this.nearMissToast.set('');
      this.nearMissClearTimer = null;
    }, 4200);
  }

  private scheduleCelebrationClear(): void {
    if (this.celebrationClearTimer) clearTimeout(this.celebrationClearTimer);
    this.celebrationClearTimer = setTimeout(() => {
      this.winCelebration.set('none');
      this.celebrationClearTimer = null;
    }, 2800);
  }

  private ensureAudio(): AudioContext | null {
    if (typeof window === 'undefined' || !this.soundEnabled()) return null;
    if (!this.audioCtx) {
      try {
        this.audioCtx = new AudioContext();
      } catch {
        return null;
      }
    }
    if (this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume();
    }
    return this.audioCtx;
  }

  private playTone(ctx: AudioContext, freq: number, t0: number, duration: number, gain: number): void {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(gain, 0.0002), t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(t0);
    osc.stop(t0 + duration + 0.03);
  }

  private playSpinStartSound(): void {
    const ctx = this.ensureAudio();
    if (!ctx) return;
    const now = ctx.currentTime;
    this.playTone(ctx, 220, now, 0.08, 0.06);
    this.playTone(ctx, 165, now + 0.07, 0.1, 0.05);
  }

  private playWinSound(level: WinCelebration): void {
    const ctx = this.ensureAudio();
    if (!ctx || level === 'none' || level === 'spark') return;
    const now = ctx.currentTime;
    if (level === 'nice') {
      this.playTone(ctx, 392, now, 0.12, 0.07);
      this.playTone(ctx, 523.25, now + 0.11, 0.18, 0.08);
    } else if (level === 'great') {
      [392, 493.88, 587.33].forEach((f, i) => this.playTone(ctx, f, now + i * 0.1, 0.14, 0.07));
    } else if (level === 'huge') {
      [329.63, 415.3, 523.25, 659.25].forEach((f, i) => this.playTone(ctx, f, now + i * 0.09, 0.16, 0.075));
    } else {
      [261.63, 329.63, 392, 523.25, 659.25, 783.99].forEach((f, i) => this.playTone(ctx, f, now + i * 0.07, 0.18, 0.08));
    }
  }

  private pulseHaptics(level: WinCelebration, goldenTrigger: boolean): void {
    if (typeof navigator === 'undefined' || !navigator.vibrate) return;
    if (goldenTrigger) {
      navigator.vibrate([30, 40, 30, 50, 40]);
      return;
    }
    if (level === 'epic') navigator.vibrate([25, 30, 25, 35, 50]);
    else if (level === 'huge') navigator.vibrate([20, 25, 35]);
    else if (level === 'great') navigator.vibrate([18, 22, 28]);
    else if (level === 'nice') navigator.vibrate([15, 20]);
  }

  openSettings(): void {
    console.log('Settings');
  }

  buyPass(): void {
    console.log('Buy Pass');
  }

}
