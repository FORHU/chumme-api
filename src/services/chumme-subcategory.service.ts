import ChummeSubCategoryRepo from "../repositories/chumme-subcategory.repository";
import { mapLiveStatus } from "../utils/community-mapping.util";
import { getLiveArtists } from "../repositories/chumme-artist.repository";
import S3Util from "../utils/s3.util";
import S3PresignedUtil from "../utils/s3-presigned.util";
import logger from "../utils/logger";
import { assistantAuthor } from "./chumme-assistant-user";

export default class ChummeSubCategorySvc {
  /**
   * Create a new chumme subcategory
   * Validates parent category exists and name is unique within category
   */
  static async createSubCategory(data: {
    name: string;
    chummeCategoryId: string;
    ownerId: string;
    isAd: boolean;
    keyPassword?: string;
    traits?: "NONE" | "COMMUNITIES" | "ENTERTAINMENT";
    position?: any;
    colorSet?: any;
    sizeSet?: any;
    border?: any;
    shadow?: any;
    opacity?: number;
    capacity?: number;
    status?: string;
    metaData?: any;
    tags?: string[];
    emojiIcon?: string;
    aiChatEnabled?: boolean;
    discoveryEnabled?: boolean;
    note?: string;
    channelId?: string[];
  }) {
    // Verify parent category exists
    const categoryExists = await ChummeSubCategoryRepo.categoryExists(
      data.chummeCategoryId,
    );
    if (!categoryExists) {
      throw new Error("Parent category not found");
    }

    // Check if subcategory with same name already exists in this category (case-insensitive)
    const existingSubCategory =
      await ChummeSubCategoryRepo.findSubCategoryByName(
        data.name,
        data.chummeCategoryId,
      );
    if (existingSubCategory) {
      throw new Error(
        `Subcategory with name "${data.name}" already exists in this category`,
      );
    }

    const {
      position,
      colorSet,
      sizeSet,
      border,
      shadow,
      opacity,
      capacity,
      status,
      metaData,
      tags,
      emojiIcon,
      aiChatEnabled,
      discoveryEnabled,
      ...rest
    } = data;

    const subCategory = await ChummeSubCategoryRepo.createSubCategory({
      ...rest,
      chummeTraits: data.traits,
      chummeVisualDesign: {
        position,
        colorSet,
        sizeSet,
        border,
        shadow,
        opacity,
        capacity,
        status,
        metaData,
        tags,
        emojiIcon,
        aiChatEnabled,
        discoveryEnabled,
      },
    });
    return subCategory;
  }

  /**
   * Get all chumme subcategories
   * Optionally filter by category
   */
  static async getAllSubCategories(
    params: { categoryId?: string; publicOnly?: boolean } = {},
  ) {
    const subCategories =
      await ChummeSubCategoryRepo.getAllSubCategories(params);
    const liveArtists = await getLiveArtists();
    return subCategories.map((sub) => {
      const mapped = mapLiveStatus(sub, liveArtists);
      return {
        ...mapped,
        membersCount: mapped.populationCount || 0,
      };
    });
  }

  /**
   * Get chumme subcategory by ID
   */
  static async getSubCategoryById(id: string) {
    const subCategory = await ChummeSubCategoryRepo.getSubCategoryById(id);
    if (!subCategory) {
      throw new Error("Subcategory not found");
    }
    const liveArtists = await getLiveArtists();
    const mapped = mapLiveStatus(subCategory, liveArtists);
    return {
      ...mapped,
      membersCount: mapped.populationCount || 0,
    };
  }

  /**
   * Get subcategories strictly by a parent chumme category ID
   */
  static async getChummeSubCategoryByChummeCategoryID(
    categoryId: string,
    params: { publicOnly?: boolean } = {},
  ) {
    const subCategories =
      await ChummeSubCategoryRepo.getChummeSubCategoryByChummeCategoryID(
        categoryId,
        params,
      );
    const liveArtists = await getLiveArtists();
    return subCategories.map((sub) => {
      const mapped = mapLiveStatus(sub, liveArtists);
      return {
        ...mapped,
        membersCount: mapped.populationCount || 0,
      };
    });
  }

  /**
   * Update chumme subcategory
   * Validates name uniqueness and parent category if changed
   */
  static async updateSubCategory(
    id: string,
    data: {
      name?: string;
      chummeCategoryId?: string;
      isAd?: boolean;
      keyPassword?: string;
      traits?: "NONE" | "COMMUNITIES" | "ENTERTAINMENT";
      position?: any;
      colorSet?: any;
      sizeSet?: any;
      border?: any;
      shadow?: any;
      opacity?: number;
      capacity?: number;
      status?: string;
      metaData?: any;
      tags?: string[];
      ownerId?: string;
      emojiIcon?: string;
      aiChatEnabled?: boolean;
      discoveryEnabled?: boolean;
      note?: string;
      channelId?: string[];
    },
  ) {
    // Check if subcategory exists
    const subCategory = await ChummeSubCategoryRepo.getSubCategoryById(id);
    if (!subCategory) {
      throw new Error("Subcategory not found");
    }

    // If changing category, verify new category exists
    if (data.chummeCategoryId) {
      const categoryExists = await ChummeSubCategoryRepo.categoryExists(
        data.chummeCategoryId,
      );
      if (!categoryExists) {
        throw new Error("Parent category not found");
      }
    }

    // If changing name, check for duplicates in the target category
    if (data.name) {
      const targetCategoryId =
        data.chummeCategoryId || subCategory.chummeCategoryId;
      const existingSubCategory =
        await ChummeSubCategoryRepo.findSubCategoryByName(
          data.name,
          targetCategoryId,
        );
      if (existingSubCategory && existingSubCategory.id !== id) {
        throw new Error(
          "Subcategory with this name already exists in this category",
        );
      }
    }

    const {
      position,
      colorSet,
      sizeSet,
      border,
      shadow,
      opacity,
      capacity,
      status,
      metaData,
      tags,
      emojiIcon,
      aiChatEnabled,
      discoveryEnabled,
      ...rest
    } = data;

    return ChummeSubCategoryRepo.updateSubCategory(id, {
      ...rest,
      chummeTraits: data.traits,
      chummeVisualDesign: {
        position,
        colorSet,
        sizeSet,
        border,
        shadow,
        opacity,
        capacity,
        status,
        metaData,
        tags,
        emojiIcon,
        aiChatEnabled,
        discoveryEnabled,
      },
    });
  }

  /**
   * Delete chumme subcategory
   * Prevents deletion if subcategory has active rooms
   */
  static async deleteSubCategory(id: string) {
    // Check if subcategory exists
    const subCategory = await ChummeSubCategoryRepo.getSubCategoryById(id);
    if (!subCategory) {
      throw new Error("Subcategory not found");
    }

    // Check if subcategory has active members
    const hasMembers = await ChummeSubCategoryRepo.hasActiveChatMembers(id);
    if (hasMembers) {
      throw new Error(
        "Cannot delete subcategory with active chat members. Please remove all members first.",
      );
    }

    return ChummeSubCategoryRepo.softDeleteSubCategory(id);
  }

  /**
   * Alias for getSubCategoryById for compatibility
   */
  static async findById(id: string) {
    return this.getSubCategoryById(id);
  }

  /**
   * Helper to map a raw message to the structure expected by the frontend
   * (Migrated from legacy ChummeSvc)
   */
  static async mapMessageWithSignedUrl(msg: any) {
    let voiceNote = undefined;
    let videoNote = undefined;

    if (msg.voiceMessage) {
      voiceNote = {
        duration: msg.voiceMessage.metaData?.duration || 0,
        waveform: msg.voiceMessage.metaData?.waveform || [],
        isSynthetic: msg.voiceMessage.metaData?.syntheticVoice?.version === 1,
        audioUrl: await this.signFileUrl(msg.voiceMessage.fileUrl),
      };
    }

    if (msg.videoMessage) {
      const meta = msg.videoMessage.metaData ?? {};
      videoNote = {
        duration: meta.duration || 0,
        videoUrl: await this.signFileUrl(msg.videoMessage.fileUrl),
        // Absent on videos sent before posters existed.
        posterUrl: meta.posterUrl
          ? await this.signFileUrl(meta.posterUrl)
          : undefined,
        width: meta.width,
        height: meta.height,
      };
    }

    // In a Circle room only Chumme writes system messages. Its early answers
    // were saved under the asker's account, so show every one as Chumme's.
    const isAssistant = msg.isSystem === true;
    const author = isAssistant ? await assistantAuthor() : msg.author;

    return {
      ...msg,
      author,
      user: author,
      isAssistant,
      voiceNote,
      videoNote,
      imageNote: await this.imageNoteFor(msg),
    };
  }

  /** A post's photo: a signed URL plus its size when the app reported it. */
  static async imageNoteFor(msg: any) {
    const file = msg.imageMessage;
    if (!file?.fileUrl) return undefined;
    const meta = file.metaData ?? {};
    return {
      imageUrl: await this.signFileUrl(file.fileUrl),
      width: meta.width,
      height: meta.height,
    };
  }

  private static async signFileUrl(fileUrl: string) {
    const key = (S3Util as any).getKeyFromUrl(fileUrl);
    if (!key) return fileUrl; // Fallback to raw

    try {
      return await S3PresignedUtil.getDownloadUrl(key);
    } catch (err) {
      logger.error(
        `[ChummeSubCategorySvc] Error signing URL for key ${key}:`,
        err,
      );
      return fileUrl;
    }
  }
}
