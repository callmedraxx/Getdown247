import { ParsedBetDescription } from "../types/bet";

/**
 * Parses a bet description string to extract rotation number, player/team name, and odds.
 * Example: "[400202] SHOHEI OHTANI +165" -> { rotationNumber: "400202", playerOrTeamName: "SHOHEI OHTANI", odds: "+165" }
 */
export function parseBetDescription(
  description: string
): ParsedBetDescription {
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

