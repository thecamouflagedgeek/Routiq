/** Photos of the areas Routiq suggests, from Wikimedia Commons. Their licences ask for the credit shown in Settings. */
export interface AreaPhoto {
  area: string
  src: string
  title: string
  artist: string
  license: string
  page: string
}

export const AREA_PHOTOS: AreaPhoto[] = [
  { area: 'Bandra West', src: '/places/bandra.webp', title: 'Mumbai Bandra-Worli Sea Link', artist: 'Rutiknatekar', license: 'CC BY-SA 4.0', page: 'https://commons.wikimedia.org/wiki/File:Mumbai_Bandra-Worli_Sea_Link.jpg' },
  { area: 'Malad West', src: '/places/malad.webp', title: 'Aksa Beach afternoon', artist: 'Sobarwiki', license: 'Public domain', page: 'https://commons.wikimedia.org/wiki/File:Aksa_Beach_afternoon.jpg' },
  { area: 'Andheri East', src: '/places/andheri.webp', title: 'New Andheri Station East', artist: 'Fuwad ca', license: 'CC BY 3.0', page: 'https://commons.wikimedia.org/wiki/File:New_Andheri_Station_East.jpg' },
  { area: 'Borivali West', src: '/places/borivali.webp', title: 'Backside of global vipassana PAGODA', artist: 'Vinit Bhalerao', license: 'CC BY-SA 4.0', page: 'https://commons.wikimedia.org/wiki/File:Backside_of_global_vipassana_PAGODA.jpg' },
  { area: 'Dadar West', src: '/places/dadar.webp', title: 'Bouquets sold at Dadar flower market', artist: 'Tiven2240', license: 'CC BY-SA 4.0', page: 'https://commons.wikimedia.org/wiki/File:Bouquets_sold_at_Dadar_flower_market.jpg' },
  { area: 'Goregaon East', src: '/places/goregaon.webp', title: 'Road inside Aarey Colony', artist: 'Aalokmjoshi', license: 'CC BY-SA 4.0', page: 'https://commons.wikimedia.org/wiki/File:Road_inside_Aarey_Colony.jpg' },
  { area: 'Kandivali West', src: '/places/kandivali.webp', title: 'Mumbai, Kandivali Lokhandwala suburbs in 2014', artist: 'Ask27', license: 'CC BY-SA 4.0', page: 'https://commons.wikimedia.org/wiki/File:Mumbai,_Kandivali_Lokhandwala_suburbs_in_2014.JPG' },
  { area: 'Powai', src: '/places/powai.webp', title: 'Powai lake hiranandani', artist: 'Shishirdasika', license: 'CC BY-SA 4.0', page: 'https://commons.wikimedia.org/wiki/File:Powai_lake_hiranandani.jpg' },
]

export const areaPhoto = (name: string | undefined): string | null => AREA_PHOTOS.find(p => p.area === name)?.src ?? null
