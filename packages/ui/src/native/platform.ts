import { Platform as NativePlatform } from 'react-native'
import type { PlatformInfo } from '../types.ts'

export const Platform: PlatformInfo = { OS: NativePlatform.OS as PlatformInfo['OS'] }
