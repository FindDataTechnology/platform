/** Minimal declarations for the board-hub model imported by the JSX view. */
export type BoardHubPack = {
  packId?: string;
  id?: string;
  name?: string;
  version?: string | number | null;
  manifest?: { dashboard?: unknown } | null;
};
export type PackBoard = {
  packId: string;
  version: string | number | null;
  title: string;
  source: string;
  href: string;
  contentPackIds: string[];
};
export type BoardHubView = {
  packBoards: PackBoard[];
  excludedPackIds: string[];
  total: number;
  humanBoard: {
    source: string;
    title: string;
    subViews: Array<{ key: string; label: string; hash: string }>;
  };
};
export const TIDE_HUMAN_BOARD_SOURCE: string;
export function packDashboardHref(board: { packId: string }): string;
export function projectBoardHub(installedPacks?: BoardHubPack[]): BoardHubView;
