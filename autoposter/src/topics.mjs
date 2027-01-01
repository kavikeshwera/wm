// Rough headline topics, used for labels, variety and, where a page sets them, topic preferences.
const TOPICS = [
  ['sports', /\b(nfl|nba|wnba|mlb|nhl|mls|ncaa|ufc|nascar|pga|super bowl|(rose|sugar|orange|cotton|peach|fiesta) bowl|playoffs?|quarterback|touchdowns?|world series|olympi\w*|world cup|college football|head coach|linebacker|wide receiver|home run|grand slam)\b/i],
  ['crime', /\b(shoot\w*|shot|gunman|gunfire|stabb\w*|murder\w*|homicide|kill(s|ed|ing|er)?|kidnap\w*|rap(e|ed|ist)|sexual\w*|assault\w*|abus\w*|suspects?|arrest\w*|charged with|sentenced|manslaughter|massacre|terror\w*)\b/i],
  ['conflict', /\b(warships?|troops|military|missiles?|airstrikes?|strikes? on|soldiers?|navy|war|ceasefire|hostages?)\b/i],
  ['recall', /\brecall(s|ed|ing)?\b/i],
  ['weather', /\b(storms?|tornado\w*|hurricane\w*|blizzard\w*|snow\w*|flood\w*|wildfires?|heat wave|cold snap|weather|earthquakes?|ice storm|power outages?)\b/i],
  ['politics', /\b(trump|vance|biden|harris|newsom|democrats?|democratic|republicans?|gop|maga|senat\w*|congress\w*|house (speaker|panel|vote)|white house|election\w*|midterms?|campaign|partisan|impeach\w*|supreme court|immigration|ice agents?|abortion|governor|pentagon|deport\w*|shutdown)\b/i],
  ['health', /\b(cdc|fda|health|vaccin\w*|flu|covid|measles|virus|outbreak|hospitals?|cancer|drug|medicare|medicaid|disease)\b/i],
  ['money', /\b(prices?|inflation|mortgage|rates?|jobs?|unemployment|wages?|stocks?|wall street|dow|nasdaq|fed|irs|tax\w*|social security|housing|retail\w*|shoppers|sales|layoffs?|tariffs?|economy|gas|grocer\w*|bank\w*|airlines?|flights?)\b/i],
  ['technology', /\b(ai|apple|google|microsoft|amazon|openai|nvidia|tesla|spacex|nasa|chips?|iphone|android|cyber\w*|hack\w*|data breach|robot\w*|software|app)\b/i],
  ['entertainment', /\b(movies?|films?|hbo|netflix|disney|hulu|actors?|actress\w*|singers?|rapper|albums?|concerts?|grammys?|oscars?|emmys?|golden globes?|box office|hollywood|celebrit\w*|broadway|sitcom|tv (show|series))\b/i],
];
export const topicOf = (title) => TOPICS.find(([, re]) => re.test(title))?.[0] ?? null;
export const TOPIC_LABELS = { recall: 'Recall', weather: 'Weather', health: 'Health', money: 'Money', technology: 'Technology', entertainment: 'Entertainment', sports: 'Sports', politics: 'Politics' };
