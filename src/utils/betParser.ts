import { ParsedBetDescription } from "../types/bet";

/**
 * Parses a getdown247 bet description string.
 * Format: "[RBL] - DST Straight|ID:375912620 Boston Celtics vs Sacramento Kings Neemias Queta (BOS) Over 7.5 Total Rebounds"
 */
export function parseGetdownDescription(description: string): ParsedBetDescription {
  // Match pattern: [TYPE] - BET_TYPE|ID:NUMBER MATCHUP PROPOSITION
  const match = description.match(
    /^\[([^\]]+)\]\s*-\s*([^|]+)\|ID:(\d+)\s+(.+)$/
  );

  if (match) {
    const betType = match[2].trim(); // e.g., "DST Straight"
    const betId = match[3]; // e.g., "375912620"
    const restOfDescription = match[4].trim();

    // Try to extract matchup and proposition
    // Look for "vs" to split matchup from proposition
    // Pattern: "Team1 vs Team2 PlayerName (Team) Over/Under X.X Stat"
    const vsMatch = restOfDescription.match(/^(.+?\s+vs\s+[^\s]+)\s+(.+)$/i);

    let matchup: string | undefined;
    let proposition: string | undefined;

    if (vsMatch) {
      matchup = vsMatch[1].trim();
      proposition = vsMatch[2].trim();
    } else {
      // Fallback: entire rest is the proposition
      proposition = restOfDescription;
    }

    return {
      playerOrTeamName: proposition || restOfDescription,
      cleanDescription: description,
      betType,
      betId,
      matchup,
      proposition,
    };
  }

  // Fallback: return as-is
  return {
    playerOrTeamName: description.trim(),
    cleanDescription: description,
  };
}

/**
 * Parses a bet description string to extract rotation number, player/team name, and odds.
 * Example: "[400202] SHOHEI OHTANI +165" -> { rotationNumber: "400202", playerOrTeamName: "SHOHEI OHTANI", odds: "+165" }
 * Also handles getdown247 format.
 */
export function parseBetDescription(
  description: string
): ParsedBetDescription {
  // Check if it's getdown247 format (contains "|ID:")
  if (description.includes("|ID:")) {
    return parseGetdownDescription(description);
  }
  // Match pattern like [400202] SHOHEI OHTANI +165
  const rotationMatch = description.match(/^\[(\d+)\]\s*(.+?)(\s+([+-]\d+))?$/);
  
  if (rotationMatch) {
    const rotationNumber = rotationMatch[1];
    const rest = rotationMatch[2].trim();
    const odds = rotationMatch[4] || undefined;
    
    // Try to extract odds from the end if not captured in the main match
    const oddsMatch = rest.match(/\s+([+-]\d+)$/);
    const finalOdds = odds || oddsMatch?.[1];
    const playerOrTeamName = finalOdds ? rest.replace(/\s+[+-]\d+$/, "").trim() : rest;
    
    return {
      rotationNumber,
      playerOrTeamName: playerOrTeamName || rest,
      odds: finalOdds,
      cleanDescription: description,
    };
  }
  
  // Try to match odds at the end if no rotation number
  const oddsOnlyMatch = description.match(/^(.+?)\s+([+-]\d+)$/);
  if (oddsOnlyMatch) {
    return {
      playerOrTeamName: oddsOnlyMatch[1].trim(),
      odds: oddsOnlyMatch[2],
      cleanDescription: description,
    };
  }
  
  // Fallback: return as-is
  return {
    playerOrTeamName: description.trim(),
    cleanDescription: description,
  };
}

/**
 * Parses a date string in format like "2/24/2025 11:33:23 PM" or "11/13/2025 7:00:00 PM" or ISO format
 */
function parseDate(dateString: string): Date | null {
  try {
    // Try parsing as-is first (for ISO dates)
    let date = new Date(dateString);
    if (!isNaN(date.getTime())) {
      return date;
    }
    
    // Try parsing M/D/YYYY H:MM:SS AM/PM format (with seconds)
    let match = dateString.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2}):(\d{2})\s+(AM|PM)$/i);
    if (match) {
      let month = parseInt(match[1], 10) - 1; // 0-indexed
      const day = parseInt(match[2], 10);
      const year = parseInt(match[3], 10);
      let hours = parseInt(match[4], 10);
      const minutes = parseInt(match[5], 10);
      const seconds = parseInt(match[6], 10);
      const ampm = match[7].toUpperCase();
      
      if (ampm === "PM" && hours !== 12) {
        hours += 12;
      } else if (ampm === "AM" && hours === 12) {
        hours = 0;
      }
      
      date = new Date(year, month, day, hours, minutes, seconds);
      if (!isNaN(date.getTime())) {
        return date;
      }
    }
    
    // Try parsing M/D/YYYY H:MM AM/PM format (without seconds)
    match = dateString.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s+(AM|PM)$/i);
    if (match) {
      let month = parseInt(match[1], 10) - 1; // 0-indexed
      const day = parseInt(match[2], 10);
      const year = parseInt(match[3], 10);
      let hours = parseInt(match[4], 10);
      const minutes = parseInt(match[5], 10);
      const ampm = match[6].toUpperCase();
      
      if (ampm === "PM" && hours !== 12) {
        hours += 12;
      } else if (ampm === "AM" && hours === 12) {
        hours = 0;
      }
      
      date = new Date(year, month, day, hours, minutes, 0);
      if (!isNaN(date.getTime())) {
        return date;
      }
    }
    
    return null;
  } catch {
    return null;
  }
}

/**
 * Formats a date string to a readable format like "Feb 24th 11:33 PM"
 */
export function formatPlacedDate(dateString: string): string {
  const date = parseDate(dateString);
  if (!date) {
    return dateString;
  }
  
  const months = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
  ];
  
  const month = months[date.getMonth()];
  const day = date.getDate();
  const daySuffix = getDaySuffix(day);
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const ampm = hours >= 12 ? "PM" : "AM";
  const displayHours = hours % 12 || 12;
  const displayMinutes = minutes.toString().padStart(2, "0");
  
  return `${month} ${day}${daySuffix} ${displayHours}:${displayMinutes} ${ampm}`;
}

/**
 * Formats a game date string to a readable format like "Nov 13th 7:00 PM"
 */
export function formatGameDate(dateString: string): string {
  const date = parseDate(dateString);
  if (!date) {
    return dateString;
  }
  
  const months = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
  ];
  
  const month = months[date.getMonth()];
  const day = date.getDate();
  const daySuffix = getDaySuffix(day);
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const ampm = hours >= 12 ? "PM" : "AM";
  const displayHours = hours % 12 || 12;
  const displayMinutes = minutes.toString().padStart(2, "0");
  
  return `${month} ${day}${daySuffix} ${displayHours}:${displayMinutes} ${ampm}`;
}

function getDaySuffix(day: number): string {
  if (day >= 11 && day <= 13) {
    return "th";
  }
  switch (day % 10) {
    case 1:
      return "st";
    case 2:
      return "nd";
    case 3:
      return "rd";
    default:
      return "th";
  }
}

/**
 * Determines if a date falls in DST period (EDT) in the US
 * DST runs from 2nd Sunday in March to 1st Sunday in November
 */
function isDST(date: Date): boolean {
  const year = date.getFullYear();
  const month = date.getMonth();
  const day = date.getDate();
  
  // DST starts: 2nd Sunday in March
  // DST ends: 1st Sunday in November
  
  // If month is before March or after November, it's EST
  if (month < 2 || month > 10) {
    return false;
  }
  
  // If month is April through October, it's definitely DST
  if (month > 2 && month < 10) {
    return true;
  }
  
  // March: check if after 2nd Sunday
  if (month === 2) {
    // Find 2nd Sunday of March
    const firstDay = new Date(year, 2, 1).getDay(); // 0 = Sunday
    const secondSunday = firstDay === 0 ? 8 : 15 - firstDay; // 2nd Sunday
    return day >= secondSunday;
  }
  
  // November: check if before 1st Sunday
  if (month === 10) {
    // Find 1st Sunday of November
    const firstDay = new Date(year, 10, 1).getDay(); // 0 = Sunday
    const firstSunday = firstDay === 0 ? 1 : 8 - firstDay; // 1st Sunday
    return day < firstSunday;
  }
  
  return false;
}

/**
 * Parses a date string assuming it's in EST/EDT timezone
 * Returns a Date object representing that time in UTC
 */
function parseDateAsEST(dateString: string): Date | null {
  const parsed = parseDate(dateString);
  if (!parsed) {
    return null;
  }
  
  // Extract date components
  const year = parsed.getFullYear();
  const month = parsed.getMonth();
  const day = parsed.getDate();
  const hours = parsed.getHours();
  const minutes = parsed.getMinutes();
  const seconds = parsed.getSeconds();
  
  // Create a date object to check DST
  const checkDate = new Date(year, month, day, hours, minutes, seconds);
  const dst = isDST(checkDate);
  
  // EST is UTC-5 (300 minutes), EDT is UTC-4 (240 minutes)
  // Negative because EST is behind UTC
  const estOffsetMinutes = dst ? -240 : -300;
  
  // Create ISO string with EST/EDT offset
  const offsetHours = Math.floor(Math.abs(estOffsetMinutes) / 60);
  const offsetSign = '-'; // EST/EDT is always behind UTC
  const offsetHoursStr = offsetHours.toString().padStart(2, '0');
  const offsetMinutesStr = (Math.abs(estOffsetMinutes) % 60).toString().padStart(2, '0');
  
  const monthStr = (month + 1).toString().padStart(2, '0');
  const dayStr = day.toString().padStart(2, '0');
  const hoursStr = hours.toString().padStart(2, '0');
  const minutesStr = minutes.toString().padStart(2, '0');
  const secondsStr = seconds.toString().padStart(2, '0');
  
  // Create ISO string: YYYY-MM-DDTHH:MM:SS+/-HH:MM
  const isoString = `${year}-${monthStr}-${dayStr}T${hoursStr}:${minutesStr}:${secondsStr}${offsetSign}${offsetHoursStr}:${offsetMinutesStr}`;
  
  return new Date(isoString);
}

/**
 * Gets current time as a Date object in UTC
 * Since parseDateAsEST() converts EST to UTC, we just need current UTC time for comparison
 */
function getCurrentEST(): Date {
  // parseDateAsEST() already converts EST to UTC, so we just need current UTC time
  return new Date();
}

/**
 * Checks if a game date/time has already passed (in EST timezone)
 * For parlay bets with multiple game times, returns true only if ALL game times have passed
 * Returns true if the game time(s) is/are in the past, false otherwise
 */
export function isGameTimePast(gameDateTime: string | string[]): boolean {
  // Get current time in UTC (for comparison)
  const nowUTC = getCurrentEST();
  
  // Handle array of game times (parlay bets)
  if (Array.isArray(gameDateTime)) {
    // For parlay bets: only skip if ALL game times have passed
    // If any game time hasn't passed yet, allow notification
    for (const gameTime of gameDateTime) {
      const gameDate = parseDateAsEST(gameTime);
      if (!gameDate) {
        // If we can't parse a date, err on the side of caution and allow notification
        continue;
      }
      // If this game time hasn't passed yet, don't skip the notification
      if (gameDate >= nowUTC) {
        return false;
      }
    }
    // All game times have passed
    return true;
  }
  
  // Single game time (straight bet)
  const gameDate = parseDateAsEST(gameDateTime);
  if (!gameDate) {
    // If we can't parse the date, err on the side of caution and allow notification
    return false;
  }
  
  // Compare: if game time is before current UTC time, it has passed
  return gameDate < nowUTC;
}

