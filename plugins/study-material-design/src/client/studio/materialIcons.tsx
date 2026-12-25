import { Award, BookOpen, CalendarDays, ClipboardCheck, FileBadge, Flag, Frame, GalleryHorizontal,
  IdCard, Image, PanelTop, PanelsTopLeft, RectangleHorizontal, Signpost, Smartphone, Ticket } from 'lucide-react'
import type { ReactNode } from 'react'

export const MATERIAL_ICON: Record<string, ReactNode> = {
  keyvisual: <GalleryHorizontal/>, banner: <RectangleHorizontal/>, backdrop: <Frame/>, flag: <Flag/>,
  sign: <Signpost/>, rollup: <PanelTop/>, badge: <IdCard/>, wristband: <Ticket/>, certificate: <FileBadge/>,
  award: <Award/>, 'tent-card': <PanelsTopLeft/>, handbook: <BookOpen/>, itinerary: <CalendarDays/>,
  checkin: <ClipboardCheck/>, poster: <Image/>, social: <Smartphone/>,
}
